// Gateway HTTP client (daemon-modules.md "client.rs"). The only module that calls the server.
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_RANGE, CONTENT_TYPE, ETAG, IF_NONE_MATCH, RANGE, RETRY_AFTER};
use reqwest::{Method, RequestBuilder, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use url::Url;

use crate::error::{ApiError, ErrorCode};
use crate::wire::{
    AckRequest, AckResponse, CatalogResponse, DeviceRequest, ErrorEnvelope, Job, JobCancelByKeyRequest, JobListQuery,
    JobListResponse, JobSubmitRequest, MeResponse, QuoteRequest, QuoteResponse, RefreshRequest, TokenRequest, TokenResponse, Upload,
    UsageListResponse, UsageQuery,
};

#[async_trait::async_trait]
pub trait ServerApi: Send + Sync {
    /// POST /auth/token
    async fn token_exchange(&self, code: &str, verifier: &str) -> Result<TokenResponse, ApiError>;
    /// POST /auth/refresh
    async fn refresh(&self, refresh_token: &str) -> Result<TokenResponse, ApiError>;
    /// POST /auth/logout
    async fn logout(&self, refresh_token: &str) -> Result<(), ApiError>;
    /// POST /auth/device
    async fn create_device_session(&self, access_token: &str, req: &DeviceRequest) -> Result<TokenResponse, ApiError>;
    async fn me(&self, at: &str) -> Result<MeResponse, ApiError>;
    /// None on 304.
    async fn catalog(&self, at: &str, if_none_match: Option<&str>) -> Result<Option<CatalogResponse>, ApiError>;
    async fn quote(&self, at: &str, req: &QuoteRequest) -> Result<QuoteResponse, ApiError>;
    async fn upload(&self, at: &str, bytes: Vec<u8>, mime: &str, filename: Option<&str>) -> Result<Upload, ApiError>;
    /// Returns (job, replayed).
    async fn submit_job(&self, at: &str, req: &JobSubmitRequest, idempotency_key: &str) -> Result<(Job, bool), ApiError>;
    async fn get_job(&self, at: &str, id: &str) -> Result<Job, ApiError>;
    async fn list_jobs(&self, at: &str, q: &JobListQuery) -> Result<JobListResponse, ApiError>;
    async fn cancel_job(&self, at: &str, id: &str) -> Result<Job, ApiError>;
    /// POST /api/jobs/cancel-by-key: cancel of a submit whose outcome is unknown, without replaying it. Returns
    /// the job of the key: canceled (a tombstone when the submit never arrived: a late submit with that key
    /// replays it and never runs) or unchanged when it already left `queued`.
    async fn cancel_by_key(&self, at: &str, req: &JobSubmitRequest, idempotency_key: &str) -> Result<Job, ApiError>;
    /// Streams to `dest` (tmp file), resuming with Range from `offset`; returns total bytes.
    async fn download_asset(&self, at: &str, id: &str, n: u32, offset: u64, dest: &mut tokio::fs::File) -> Result<u64, ApiError>;
    async fn ack_job(&self, at: &str, id: &str) -> Result<AckResponse, ApiError>;
    async fn usage(&self, at: &str, q: &UsageQuery) -> Result<UsageListResponse, ApiError>;

    /// A client bound to `server_url` (session secrets of one server must never go to another).
    /// `None` means "use `self`": it already talks to that server, or it cannot be re-pointed (test doubles).
    fn for_server(&self, _server_url: &str) -> Option<std::sync::Arc<dyn ServerApi>> {
        None
    }
}

/// Same server URL up to a trailing slash and letter case.
pub fn same_server_url(a: &str, b: &str) -> bool {
    a.trim().trim_end_matches('/').eq_ignore_ascii_case(b.trim().trim_end_matches('/'))
}

pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// Uploads carry up to 20 MiB; they get a longer total timeout than JSON calls.
pub const UPLOAD_TIMEOUT: Duration = Duration::from_secs(300);
/// Downloads have no total timeout; the connection is dropped when no byte arrives for this long.
pub const DOWNLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// reqwest implementation. Header X-ArgoLink-Client: "cli/<version>" or "daemon/<version>".
pub struct HttpServerApi {
    base: Url,
    /// JSON calls: connect 10 s, total 60 s.
    http: reqwest::Client,
    /// Asset downloads: connect 10 s, idle (read) timeout 60 s, no total timeout.
    dl: reqwest::Client,
    client_header: String,
}

impl HttpServerApi {
    pub fn new(base: Url, client_header: String) -> anyhow::Result<Self> {
        let mut headers = HeaderMap::new();
        headers.insert("X-ArgoLink-Client", HeaderValue::from_str(&client_header)?);
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .default_headers(headers.clone())
            .build()?;
        let dl = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(DOWNLOAD_IDLE_TIMEOUT)
            .default_headers(headers)
            .build()?;
        Ok(HttpServerApi { base, http, dl, client_header })
    }

    pub fn base(&self) -> &Url {
        &self.base
    }

    /// Joins a path (starting with '/') to the base URL, keeping any path prefix of the base.
    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base.as_str().trim_end_matches('/'), path)
    }

    fn req(&self, method: Method, path: &str, at: Option<&str>) -> RequestBuilder {
        let b = self.http.request(method, self.url(path));
        match at {
            Some(t) => b.bearer_auth(t),
            None => b,
        }
    }

    async fn send(&self, b: RequestBuilder) -> Result<Response, ApiError> {
        b.send().await.map_err(transport_error)
    }

    /// Sends and decodes a 2xx JSON body; non-2xx becomes an `ApiError`.
    async fn json<T: DeserializeOwned>(&self, b: RequestBuilder) -> Result<T, ApiError> {
        let resp = self.send(b).await?;
        let resp = check(resp).await?;
        decode(resp).await
    }

    fn post_json<B: Serialize>(&self, path: &str, at: Option<&str>, body: &B) -> RequestBuilder {
        self.req(Method::POST, path, at).json(body)
    }
}

/// Percent-encodes a path segment (ids are URL-safe already; this is a safety net).
fn seg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn transport_error(e: reqwest::Error) -> ApiError {
    let msg = if e.is_timeout() {
        "Сервер ArgoLink не отвечает (таймаут)"
    } else if e.is_connect() {
        "Не удаётся подключиться к серверу ArgoLink"
    } else {
        "Ошибка сети при обращении к серверу ArgoLink"
    };
    ApiError::unreachable(format!("{msg}: {e}"))
}

fn retry_after_header(h: &HeaderMap) -> Option<u64> {
    h.get(RETRY_AFTER).and_then(|v| v.to_str().ok()).and_then(|s| s.trim().parse::<u64>().ok())
}

/// Passes 2xx/3xx-304 through; otherwise reads the error envelope.
async fn check(resp: Response) -> Result<Response, ApiError> {
    if resp.status().is_success() || resp.status() == StatusCode::NOT_MODIFIED {
        return Ok(resp);
    }
    Err(error_from_response(resp).await)
}

/// Maps a non-2xx response to `ApiError`: ErrorEnvelope body when present (HTTP status is kept),
/// otherwise a code derived from the status. `Retry-After` header wins over `error.retryAfter`.
pub async fn error_from_response(resp: Response) -> ApiError {
    let status = resp.status().as_u16();
    let header_retry = retry_after_header(resp.headers());
    let body = resp.bytes().await.unwrap_or_default();
    error_from_parts(status, header_retry, &body)
}

fn error_from_parts(status: u16, header_retry: Option<u64>, body: &[u8]) -> ApiError {
    if let Ok(env) = serde_json::from_slice::<ErrorEnvelope>(body) {
        let e = env.error;
        return ApiError {
            status,
            code: e.code,
            message: e.message,
            retry_after: header_retry.or(e.retry_after),
            details: e.details.map(serde_json::Value::Object),
        };
    }
    let (code, message) = match status {
        400 => (ErrorCode::BadRequest, "Сервер отклонил запрос"),
        401 => (ErrorCode::Unauthorized, "Требуется вход в ArgoLink"),
        403 => (ErrorCode::Forbidden, "Доступ запрещён"),
        404 => (ErrorCode::NotFound, "Не найдено"),
        413 => (ErrorCode::PayloadTooLarge, "Слишком большой запрос"),
        415 => (ErrorCode::UnsupportedMediaType, "Неподдерживаемый тип файла"),
        416 => (ErrorCode::RangeNotSatisfiable, "Неверный диапазон запроса"),
        429 => (ErrorCode::RateLimited, "Слишком много запросов, повторите позже"),
        500 => (ErrorCode::InternalError, "Внутренняя ошибка сервера"),
        503 => (ErrorCode::ServiceUnavailable, "Сервер временно недоступен"),
        502 | 504 => (ErrorCode::ServerUnreachable, "Сервер ArgoLink недоступен"),
        s if s >= 500 => (ErrorCode::InternalError, "Ошибка сервера"),
        _ => (ErrorCode::Unknown, "Неожиданный ответ сервера"),
    };
    ApiError { status, code, message: message.to_string(), retry_after: header_retry, details: None }
}

async fn decode<T: DeserializeOwned>(resp: Response) -> Result<T, ApiError> {
    let status = resp.status().as_u16();
    let bytes = resp.bytes().await.map_err(transport_error)?;
    serde_json::from_slice(&bytes).map_err(|e| ApiError {
        status,
        code: ErrorCode::InternalError,
        message: format!("Некорректный ответ сервера: {e}"),
        retry_after: None,
        details: None,
    })
}

#[async_trait::async_trait]
impl ServerApi for HttpServerApi {
    fn for_server(&self, server_url: &str) -> Option<std::sync::Arc<dyn ServerApi>> {
        if same_server_url(self.base.as_str(), server_url) {
            return None;
        }
        let base = Url::parse(server_url.trim()).ok()?;
        let api = HttpServerApi::new(base, self.client_header.clone()).ok()?;
        Some(std::sync::Arc::new(api))
    }

    async fn token_exchange(&self, code: &str, verifier: &str) -> Result<TokenResponse, ApiError> {
        let body = TokenRequest { code: code.to_string(), verifier: verifier.to_string() };
        self.json(self.post_json("/auth/token", None, &body)).await
    }

    async fn refresh(&self, refresh_token: &str) -> Result<TokenResponse, ApiError> {
        let body = RefreshRequest { refresh_token: refresh_token.to_string() };
        self.json(self.post_json("/auth/refresh", None, &body)).await
    }

    async fn logout(&self, refresh_token: &str) -> Result<(), ApiError> {
        let body = RefreshRequest { refresh_token: refresh_token.to_string() };
        let resp = self.send(self.post_json("/auth/logout", None, &body)).await?;
        check(resp).await.map(|_| ())
    }

    async fn create_device_session(&self, access_token: &str, req: &DeviceRequest) -> Result<TokenResponse, ApiError> {
        self.json(self.post_json("/auth/device", Some(access_token), req)).await
    }

    async fn me(&self, at: &str) -> Result<MeResponse, ApiError> {
        self.json(self.req(Method::GET, "/api/me", Some(at))).await
    }

    async fn catalog(&self, at: &str, if_none_match: Option<&str>) -> Result<Option<CatalogResponse>, ApiError> {
        let mut b = self.req(Method::GET, "/api/catalog", Some(at));
        if let Some(tag) = if_none_match {
            b = b.header(IF_NONE_MATCH, tag);
        }
        let resp = check(self.send(b).await?).await?;
        if resp.status() == StatusCode::NOT_MODIFIED {
            return Ok(None);
        }
        let _etag = resp.headers().get(ETAG).cloned(); // version in the body is authoritative
        decode(resp).await.map(Some)
    }

    async fn quote(&self, at: &str, req: &QuoteRequest) -> Result<QuoteResponse, ApiError> {
        self.json(self.post_json("/api/quote", Some(at), req)).await
    }

    /// Raw body upload (`Content-Type: image/*`, `X-Filename` percent-encoded).
    async fn upload(&self, at: &str, bytes: Vec<u8>, mime: &str, filename: Option<&str>) -> Result<Upload, ApiError> {
        let mut b = self
            .req(Method::POST, "/api/uploads", Some(at))
            .timeout(UPLOAD_TIMEOUT)
            .header(CONTENT_TYPE, mime)
            .body(bytes);
        if let Some(name) = filename {
            let mut enc = String::new();
            for byte in name.bytes() {
                if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
                    enc.push(byte as char);
                } else {
                    enc.push_str(&format!("%{byte:02X}"));
                }
            }
            b = b.header("X-Filename", enc);
        }
        self.json(b).await
    }

    async fn submit_job(&self, at: &str, req: &JobSubmitRequest, idempotency_key: &str) -> Result<(Job, bool), ApiError> {
        let b = self.post_json("/api/jobs", Some(at), req).header("Idempotency-Key", idempotency_key);
        let resp = check(self.send(b).await?).await?;
        let replayed = resp
            .headers()
            .get("Idempotent-Replayed")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.eq_ignore_ascii_case("true"));
        let job: Job = decode(resp).await?;
        Ok((job, replayed))
    }

    async fn get_job(&self, at: &str, id: &str) -> Result<Job, ApiError> {
        self.json(self.req(Method::GET, &format!("/api/jobs/{}", seg(id)), Some(at))).await
    }

    async fn list_jobs(&self, at: &str, q: &JobListQuery) -> Result<JobListResponse, ApiError> {
        self.json(self.req(Method::GET, "/api/jobs", Some(at)).query(q)).await
    }

    async fn cancel_job(&self, at: &str, id: &str) -> Result<Job, ApiError> {
        self.json(self.req(Method::POST, &format!("/api/jobs/{}/cancel", seg(id)), Some(at))).await
    }

    async fn cancel_by_key(&self, at: &str, req: &JobSubmitRequest, idempotency_key: &str) -> Result<Job, ApiError> {
        let body = JobCancelByKeyRequest::new(req, idempotency_key);
        self.json(self.post_json("/api/jobs/cancel-by-key", Some(at), &body)).await
    }

    /// Resumable streaming download.
    ///
    /// - `offset == 0`: plain GET; the file is truncated and rewritten from the start.
    /// - `offset > 0`: `Range: bytes=<offset>-`. `206` appends at `offset`; `200` (server ignored Range)
    ///   restarts from byte 0; `416` with `Content-Range: bytes */<total>` and `total == offset` means the
    ///   file is already complete.
    /// Returns the final file size. On a mid-stream error the bytes received so far stay in `dest`; call again
    /// with `offset` = bytes already stored (e.g. file length).
    async fn download_asset(&self, at: &str, id: &str, n: u32, offset: u64, dest: &mut tokio::fs::File) -> Result<u64, ApiError> {
        let path = format!("/api/jobs/{}/assets/{}", seg(id), n);
        let mut b = self.dl.get(self.url(&path)).bearer_auth(at);
        if offset > 0 {
            b = b.header(RANGE, format!("bytes={offset}-"));
        }
        let resp = self.send(b).await?;
        let status = resp.status();

        if status == StatusCode::RANGE_NOT_SATISFIABLE && offset > 0 {
            let total = resp
                .headers()
                .get(CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.rsplit('/').next())
                .and_then(|t| t.trim().parse::<u64>().ok());
            if total == Some(offset) {
                return Ok(offset);
            }
            return Err(error_from_response(resp).await);
        }
        let resp = check(resp).await?;

        let start = if status == StatusCode::PARTIAL_CONTENT { offset } else { 0 };
        let io_err = |e: std::io::Error| ApiError::new(ErrorCode::DownloadFailed, format!("Не удалось записать файл: {e}"));
        dest.seek(std::io::SeekFrom::Start(start)).await.map_err(io_err)?;
        if start == 0 {
            dest.set_len(0).await.map_err(io_err)?;
        }

        let mut written = start;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(transport_error)?;
            dest.write_all(&chunk).await.map_err(io_err)?;
            written += chunk.len() as u64;
        }
        dest.flush().await.map_err(io_err)?;
        dest.set_len(written).await.map_err(io_err)?;
        Ok(written)
    }

    async fn ack_job(&self, at: &str, id: &str) -> Result<AckResponse, ApiError> {
        self.json(self.post_json(&format!("/api/jobs/{}/ack", seg(id)), Some(at), &AckRequest {})).await
    }

    async fn usage(&self, at: &str, q: &UsageQuery) -> Result<UsageListResponse, ApiError> {
        self.json(self.req(Method::GET, "/api/usage", Some(at)).query(q)).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_mapping_keeps_status_and_retry_after() {
        let body = r#"{"error":{"code":"rate_limited","message":"Слишком часто","retryAfter":7}}"#.as_bytes();
        let e = error_from_parts(429, Some(3), body);
        assert_eq!(e.code, ErrorCode::RateLimited);
        assert_eq!(e.status, 429);
        assert_eq!(e.retry_after, Some(3));
        let e = error_from_parts(429, None, body);
        assert_eq!(e.retry_after, Some(7));
    }

    #[test]
    fn non_envelope_falls_back_to_status() {
        assert_eq!(error_from_parts(401, None, b"nope").code, ErrorCode::Unauthorized);
        assert_eq!(error_from_parts(502, None, b"<html>").code, ErrorCode::ServerUnreachable);
        assert_eq!(error_from_parts(502, None, b"<html>").status, 502);
    }

    #[test]
    fn segments_are_encoded() {
        assert_eq!(seg("job_01ABC"), "job_01ABC");
        assert_eq!(seg("a/b c"), "a%2Fb%20c");
    }
}
