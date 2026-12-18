// Daemon HTTP handlers + middleware (host/origin, bearer auth, loopback-only routes, body limits).
//
// Every error is the common ErrorEnvelope (`HttpError`). Store errors arrive as anyhow-wrapped
// `ApiError` and are downcast; anything else becomes internal_error (logged, not leaked).
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path as FsPath, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequest, FromRequestParts, Path, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use futures_util::StreamExt;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use subtle::ConstantTimeEq;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use super::AppState;
use crate::error::{ApiError, ErrorCode};
use crate::store::{JobOwner, Store};
use crate::wire::*;

/// JSON body limit of every route except `/send` (contract: 1 MiB).
pub const JSON_BODY_LIMIT: usize = 1024 * 1024;
/// `/send` body limit (contract `x-defaults.jsonBodyMaxBytes`, base64 references).
pub const SEND_BODY_LIMIT: usize = 100 * 1024 * 1024;
/// Allowed `Origin` values (contract). Requests without Origin (CLI, requestUrl) are allowed.
pub const ALLOWED_ORIGINS: [&str; 4] = ["app://obsidian.md", "capacitor://localhost", "http://localhost", "https://localhost"];
/// Max references per send, max prompt length (characters).
const MAX_REFERENCES: usize = 16;
const MAX_PROMPT_CHARS: usize = 20_000;
const EVENTS_MAX_LIMIT: u32 = 1000;
/// `/api/budget` caches server `/api/me` at most this long.
const BUDGET_TTL: Duration = Duration::from_secs(15);
/// A cached catalog older than this is reported as stale.
const CATALOG_STALE_AFTER: chrono::Duration = chrono::Duration::minutes(10);
/// Rejected requests: drain at most this much of the body for at most this long, so the client sees
/// the answer instead of a TCP reset (Windows drops the response on RST).
const DISCARD_LIMIT: usize = 1024 * 1024;
const DISCARD_TIMEOUT: Duration = Duration::from_secs(1);

// ---------- errors ----------

/// Error response: status of the ApiError (0 / non-HTTP -> the code's fixed status) + ErrorEnvelope.
#[derive(Debug)]
pub struct HttpError(pub ApiError);

impl HttpError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        HttpError(ApiError::new(code, message))
    }
}

impl From<ApiError> for HttpError {
    fn from(e: ApiError) -> Self {
        HttpError(e)
    }
}

impl From<anyhow::Error> for HttpError {
    fn from(e: anyhow::Error) -> Self {
        if let Some(api) = e.chain().find_map(|c| c.downcast_ref::<ApiError>()) {
            return HttpError(api.clone());
        }
        tracing::error!("internal error: {e:#}");
        HttpError::new(ErrorCode::InternalError, "Внутренняя ошибка демона")
    }
}

impl IntoResponse for HttpError {
    fn into_response(self) -> Response {
        let e = self.0;
        let status = if (400..=599).contains(&e.status) { e.status } else { e.code.http_status() };
        let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let details = match e.details {
            Some(Value::Object(m)) => Some(m),
            Some(other) => Some([("value".to_string(), other)].into_iter().collect()),
            None => None,
        };
        let body = ErrorEnvelope {
            error: ErrorBody { code: e.code, message: e.message, retry_after: e.retry_after, details },
        };
        let mut resp = (status, axum::Json(body)).into_response();
        if let Some(secs) = e.retry_after {
            resp.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from(secs));
        }
        resp
    }
}

type ApiResult<T> = Result<T, HttpError>;

fn bad_request(msg: impl Into<String>) -> HttpError {
    HttpError::new(ErrorCode::BadRequest, msg)
}

fn busy(msg: impl Into<String>) -> HttpError {
    HttpError::new(ErrorCode::DaemonBusy, msg)
}

/// Errors of proxied gateway calls: the daemon never answers 401 for server auth problems.
fn upstream(e: ApiError) -> HttpError {
    if e.code == ErrorCode::Unauthorized || e.status == 401 {
        return HttpError::new(ErrorCode::NotSignedIn, "Демон не вошёл в ArgoLink: войдите заново");
    }
    HttpError(e)
}

pub async fn not_found() -> HttpError {
    HttpError::new(ErrorCode::NotFound, "Не найдено")
}

// ---------- extractors ----------

/// JSON body with contract errors: too large -> payload_too_large, anything else -> bad_request.
/// The Content-Type is not required (CLI and `requestUrl` may omit it).
pub struct ApiJson<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for ApiJson<T> {
    type Rejection = HttpError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let bytes = Bytes::from_request(req, state).await.map_err(|rej| {
            if rej.status() == StatusCode::PAYLOAD_TOO_LARGE {
                HttpError::new(ErrorCode::PayloadTooLarge, "Тело запроса слишком большое")
            } else {
                bad_request(format!("Не удалось прочитать тело запроса: {}", rej.body_text()))
            }
        })?;
        serde_json::from_slice(&bytes).map(ApiJson).map_err(|e| bad_request(format!("Некорректный JSON: {e}")))
    }
}

/// Query string with bad_request on errors.
pub struct ApiQuery<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for ApiQuery<T> {
    type Rejection = HttpError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(v)| ApiQuery(v))
            .map_err(|e| bad_request(format!("Некорректные параметры запроса: {}", e.body_text())))
    }
}

/// Peer address from `ConnectInfo` (None when the router is served without it).
pub struct Peer(pub Option<SocketAddr>);

impl Peer {
    /// Only a loopback peer is local; an unknown peer counts as remote.
    pub fn is_loopback(&self) -> bool {
        self.0.is_some_and(|a| a.ip().to_canonical().is_loopback())
    }
}

impl<S: Send + Sync> FromRequestParts<S> for Peer {
    type Rejection = Infallible;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Peer(parts.extensions.get::<ConnectInfo<SocketAddr>>().map(|c| c.0)))
    }
}

// ---------- middleware ----------

/// Constant-time token comparison (length differences are not hidden; tokens have a fixed length).
pub fn token_matches(expected: &str, given: &str) -> bool {
    bool::from(expected.as_bytes().ct_eq(given.as_bytes()))
}

/// Host header check against DNS rebinding. Loopback names (`127.0.0.1`, `localhost`, `[::1]`) with the
/// listening port are always fine; with `allow_remote` any IP literal (LAN address) is accepted too.
/// Host names other than `localhost` are never accepted.
pub fn host_allowed(host: &str, port: u16, allow_remote: bool) -> bool {
    let host = host.trim().to_ascii_lowercase();
    let (name, port_str) = if let Some(rest) = host.strip_prefix('[') {
        let Some((ip, tail)) = rest.split_once(']') else { return false };
        let Some(p) = tail.strip_prefix(':') else { return false };
        (ip.to_string(), p.to_string())
    } else {
        let Some((n, p)) = host.rsplit_once(':') else { return false };
        (n.to_string(), p.to_string())
    };
    if port_str.parse::<u16>().ok() != Some(port) {
        return false;
    }
    if matches!(name.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return true;
    }
    allow_remote && name.parse::<IpAddr>().is_ok()
}

pub fn origin_allowed(origin: &str) -> bool {
    let o = origin.trim().trim_end_matches('/').to_ascii_lowercase();
    ALLOWED_ORIGINS.contains(&o.as_str())
}

/// Reads and drops a rejected request's body (bounded), see DISCARD_LIMIT.
async fn discard_body(body: Body) {
    let mut stream = body.into_data_stream();
    let mut left = DISCARD_LIMIT;
    let drain = async {
        while let Some(Ok(chunk)) = stream.next().await {
            if chunk.len() >= left {
                break;
            }
            left -= chunk.len();
        }
    };
    let _ = tokio::time::timeout(DISCARD_TIMEOUT, drain).await;
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    let v = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let (scheme, token) = v.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then(|| token.trim())
}

/// `?token=` of the WebSocket upgrade (browsers cannot set headers on WebSocket).
fn query_token(query: Option<&str>) -> Option<&str> {
    query?.split('&').find_map(|kv| kv.strip_prefix("token="))
}

fn cors_headers(resp: &mut Response, origin: Option<&HeaderValue>) {
    let h = resp.headers_mut();
    if let Some(o) = origin {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o.clone());
        h.append(header::VARY, HeaderValue::from_static("Origin"));
    }
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Authorization, Content-Type, Idempotency-Key, Range"),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, POST, PUT, PATCH, DELETE, OPTIONS"),
    );
    h.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Range, Content-Length, Accept-Ranges, ETag, Retry-After"),
    );
    h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
}

/// Order (daemon-modules.md): (1) Host/Origin -> origin_forbidden; (2) CORS preflight; (3) /health
/// passes; (4) Bearer (or `?token=` on /ws) in constant time -> unauthorized. The loopback check of
/// "local" routes is a route layer (`require_loopback`).
pub async fn guard(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let origin = req.headers().get(header::ORIGIN).cloned();
    if let Some(o) = &origin {
        if !o.to_str().is_ok_and(origin_allowed) {
            discard_body(req.into_body()).await;
            return HttpError::new(ErrorCode::OriginForbidden, "Запрос с недопустимого источника").into_response();
        }
    }
    let host_ok = req
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .or_else(|| req.uri().authority().map(|a| a.as_str()))
        .is_some_and(|h| host_allowed(h, st.net.listening.port(), st.net.allow_remote));
    if !host_ok {
        discard_body(req.into_body()).await;
        return HttpError::new(ErrorCode::OriginForbidden, "Недопустимый заголовок Host").into_response();
    }

    let mut resp = if req.method() == Method::OPTIONS {
        StatusCode::NO_CONTENT.into_response()
    } else if req.uri().path() == "/health" {
        next.run(req).await
    } else {
        let token = st.cfg.read().await.token.clone();
        let given = bearer(req.headers())
            .or_else(|| if req.uri().path() == "/ws" { query_token(req.uri().query()) } else { None })
            .unwrap_or("");
        if token_matches(&token, given) {
            next.run(req).await
        } else {
            discard_body(req.into_body()).await;
            HttpError::new(ErrorCode::Unauthorized, "Неверный или отсутствующий токен демона").into_response()
        }
    };
    cors_headers(&mut resp, origin.as_ref());
    resp
}

/// "local" auth kind: loopback peer only (after the bearer check of `guard`).
pub async fn require_loopback(peer: Peer, req: Request, next: Next) -> Response {
    if peer.is_loopback() {
        next.run(req).await
    } else {
        discard_body(req.into_body()).await;
        HttpError::new(ErrorCode::Forbidden, "Это действие доступно только с этого компьютера").into_response()
    }
}

// ---------- routes ----------

/// All /health and /api/* routes.
pub fn routes() -> Router<AppState> {
    let local = Router::new()
        .route("/api/auth", post(auth_hand_over).delete(auth_sign_out))
        .route("/api/settings", axum::routing::put(settings_put))
        .route("/api/shutdown", post(shutdown))
        .route("/api/shutdown/idle", post(shutdown_idle))
        .route_layer(middleware::from_fn(require_loopback));
    Router::new()
        .route("/health", get(health))
        .route("/api/auth", get(auth_status))
        .route("/api/catalog", get(catalog_get))
        .route("/api/quote", post(quote))
        .route("/api/budget", get(budget))
        .route("/api/usage", get(usage))
        .route("/api/sessions", get(sessions_list).post(sessions_create))
        .route("/api/sessions/{id}", get(session_get).patch(session_update).delete(session_delete))
        .route("/api/sessions/{id}/send", post(send).layer(DefaultBodyLimit::max(SEND_BODY_LIMIT)))
        .route("/api/sessions/{id}/events", get(events))
        .route("/api/sessions/{id}/assets/{ref}", get(asset))
        .route("/api/jobs", get(jobs_list))
        .route("/api/jobs/{id}", get(job_get))
        .route("/api/jobs/{id}/cancel", post(job_cancel))
        .route("/api/jobs/{id}/retry-download", post(job_retry_download))
        .route("/api/settings", get(settings_get))
        .merge(local)
}

/// Runs a short store call off the async workers.
async fn db<T, F>(st: &AppState, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Store) -> anyhow::Result<T> + Send + 'static,
{
    let store = st.store.clone();
    tokio::task::spawn_blocking(move || f(&store))
        .await
        .map_err(|e| HttpError::from(anyhow::anyhow!("store task failed: {e}")))?
        .map_err(HttpError::from)
}

fn session_not_found() -> HttpError {
    HttpError::new(ErrorCode::SessionNotFound, "Чат не найден")
}

fn job_not_found() -> HttpError {
    HttpError::new(ErrorCode::JobNotFound, "Задача не найдена")
}

async fn active_jobs(st: &AppState) -> ApiResult<u32> {
    db(st, |s| s.active_job_count()).await
}

fn same_url(a: &str, b: &str) -> bool {
    a.trim().trim_end_matches('/').eq_ignore_ascii_case(b.trim().trim_end_matches('/'))
}

// ----- health / auth -----

async fn health(State(st): State<AppState>) -> ApiResult<axum::Json<DaemonHealth>> {
    let status = st.auth.status().await;
    let cfg = st.cfg.read().await;
    Ok(axum::Json(DaemonHealth {
        ok: true,
        version: crate::VERSION.to_string(),
        api_version: 1,
        pid: std::process::id(),
        machine_id: cfg.machine_id.clone(),
        hostname: super::hostname(),
        signed_in: status.signed_in,
        user: status.user.clone(),
        server_url: status.server_url.clone().or_else(|| cfg.server_url.clone()),
    }))
}

async fn auth_status(State(st): State<AppState>) -> axum::Json<AuthStatus> {
    axum::Json(st.auth.status().await)
}

/// `uid` claim of an access token (best effort, unverified: only used for the busy check).
fn token_uid(at: &str) -> Option<String> {
    use base64::Engine;
    at.split('.').find_map(|part| {
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')).ok()?;
        let v: Value = serde_json::from_slice(&bytes).ok()?;
        v.get("uid")?.as_str().map(str::to_string)
    })
}

async fn auth_hand_over(
    State(st): State<AppState>,
    ApiJson(req): ApiJson<AuthHandOverRequest>,
) -> ApiResult<axum::Json<AuthStatus>> {
    if req.access_token.trim().is_empty() {
        return Err(bad_request("Нужен accessToken"));
    }
    let url = url::Url::parse(&req.server_url).map_err(|_| bad_request("Некорректный serverUrl"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(bad_request("serverUrl должен начинаться с http:// или https://"));
    }

    // Another server or another user while local jobs run would orphan them.
    let current = st.auth.status().await;
    if current.signed_in && active_jobs(&st).await? > 0 {
        let other_server = current.server_url.as_deref().is_some_and(|u| !same_url(u, &req.server_url));
        let other_user = match (token_uid(&req.access_token), current.user.as_ref()) {
            (Some(uid), Some(u)) => uid != u.id,
            _ => false,
        };
        if other_server || other_user {
            return Err(busy("Есть активные задачи другого входа: дождитесь их завершения"));
        }
    }

    let machine_id = st.cfg.read().await.machine_id.clone();
    let previous = st.cfg.read().await.server_url.clone().or(current.server_url.clone());
    let retargeted = match (&st.retarget, &previous) {
        (Some(r), prev) if prev.as_deref().is_none_or(|p| !same_url(p, &req.server_url)) => {
            r(&req.server_url).map_err(|e| bad_request(format!("Некорректный serverUrl: {e}")))?;
            true
        }
        _ => false,
    };

    let status = match st.auth.hand_over(&req.server_url, &req.access_token, &machine_id).await {
        Ok(s) => s,
        Err(e) => {
            if retargeted {
                if let (Some(r), Some(prev)) = (&st.retarget, &previous) {
                    let _ = r(prev);
                }
            }
            // A rejected access token is a sign-in problem of the caller, not a daemon 401.
            if e.code == ErrorCode::Unauthorized || e.status == 401 {
                return Err(HttpError::new(ErrorCode::InvalidGrant, "Токен входа отклонён сервером: войдите заново"));
            }
            return Err(HttpError(e));
        }
    };

    // Remember the server for the next start.
    let new_url = status.server_url.clone().unwrap_or(req.server_url.clone());
    {
        let mut cfg = st.cfg.write().await;
        if cfg.server_url.as_deref().is_none_or(|u| !same_url(u, &new_url)) {
            cfg.server_url = Some(new_url);
            if let Err(e) = cfg.save(&st.dir) {
                tracing::warn!("cannot save config.json: {e:#}");
            }
        }
    }
    *st.budget.lock().await = None;
    let st2 = st.clone();
    tokio::spawn(async move { st2.refresh_catalog().await });
    Ok(axum::Json(status))
}

async fn auth_sign_out(
    State(st): State<AppState>,
    ApiQuery(q): ApiQuery<SignOutQuery>,
) -> ApiResult<axum::Json<AuthStatus>> {
    if !q.force.unwrap_or(false) && active_jobs(&st).await? > 0 {
        return Err(busy("Есть активные задачи: дождитесь их завершения или выйдите принудительно (force=true)"));
    }
    let status = st.auth.sign_out().await;
    *st.budget.lock().await = None;
    Ok(axum::Json(status))
}

// ----- catalog / quote / budget -----

fn is_stale(fetched_at: &str) -> bool {
    match chrono::DateTime::parse_from_rfc3339(fetched_at) {
        Ok(t) => chrono::Utc::now().signed_duration_since(t) > CATALOG_STALE_AFTER,
        Err(_) => true,
    }
}

async fn catalog_get(State(st): State<AppState>) -> ApiResult<axum::Json<CatalogCached>> {
    if let Some(mut c) = st.catalog.cached() {
        c.stale = c.stale || is_stale(&c.fetched_at);
        return Ok(axum::Json(c));
    }
    // No cache at all: fetch now (not signed in -> not_signed_in, offline -> server_unreachable).
    let api = st.api.clone();
    let catalog = st.catalog.clone();
    let fresh = st
        .auth
        .with_token(|at| {
            let api = api.clone();
            let catalog = catalog.clone();
            async move { catalog.refresh(api.as_ref(), &at).await }
        })
        .await
        .map_err(upstream)?;
    Ok(axum::Json(fresh))
}

async fn quote(State(st): State<AppState>, ApiJson(req): ApiJson<QuoteRequest>) -> ApiResult<axum::Json<QuoteResponse>> {
    let api = st.api.clone();
    let resp = st
        .auth
        .with_token(|at| {
            let api = api.clone();
            let req = req.clone();
            async move { api.quote(&at, &req).await }
        })
        .await
        .map_err(upstream)?;
    Ok(axum::Json(resp))
}

async fn budget(State(st): State<AppState>) -> ApiResult<axum::Json<Value>> {
    let session_id = st.auth.status().await.session_id;
    let mut cache = st.budget.lock().await;
    if let Some((at, sid, value)) = cache.as_ref() {
        if at.elapsed() < BUDGET_TTL && *sid == session_id {
            return Ok(axum::Json(value.clone()));
        }
    }
    let api = st.api.clone();
    let me = st
        .auth
        .with_token(|at| {
            let api = api.clone();
            async move { api.me(&at).await }
        })
        .await
        .map_err(upstream)?;
    let value = serde_json::to_value(&me).map_err(|e| HttpError::from(anyhow::Error::from(e)))?;
    *cache = Some((Instant::now(), session_id, value.clone()));
    Ok(axum::Json(value))
}

/// Proxy of server GET /api/usage (the CLI needs it while the daemon holds session.lock).
async fn usage(State(st): State<AppState>, ApiQuery(q): ApiQuery<UsageQuery>) -> ApiResult<axum::Json<UsageListResponse>> {
    let api = st.api.clone();
    let resp = st
        .auth
        .with_token(|at| {
            let api = api.clone();
            let q = q.clone();
            async move { api.usage(&at, &q).await }
        })
        .await
        .map_err(upstream)?;
    Ok(axum::Json(resp))
}

// ----- sessions -----

async fn sessions_list(State(st): State<AppState>) -> ApiResult<axum::Json<SessionList>> {
    let items = db(&st, |s| s.list_sessions()).await?;
    Ok(axum::Json(SessionList { items }))
}

async fn sessions_create(
    State(st): State<AppState>,
    ApiJson(req): ApiJson<SessionCreateRequest>,
) -> ApiResult<(StatusCode, axum::Json<SessionInfo>)> {
    let info = db(&st, move |s| s.create_session(&req)).await?;
    st.notify(WsMessage::SessionChanged { session_id: info.id.clone(), deleted: None });
    Ok((StatusCode::CREATED, axum::Json(info)))
}

async fn session_get(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<axum::Json<SessionInfo>> {
    db(&st, move |s| s.get_session(&id)).await?.map(axum::Json).ok_or_else(session_not_found)
}

async fn session_update(
    State(st): State<AppState>,
    Path(id): Path<String>,
    ApiJson(req): ApiJson<SessionUpdateRequest>,
) -> ApiResult<axum::Json<SessionInfo>> {
    let info = db(&st, move |s| s.update_session(&id, &req)).await?.ok_or_else(session_not_found)?;
    st.notify(WsMessage::SessionChanged { session_id: info.id.clone(), deleted: None });
    Ok(axum::Json(info))
}

async fn session_delete(
    State(st): State<AppState>,
    Path(id): Path<String>,
    ApiQuery(q): ApiQuery<SessionDeleteQuery>,
) -> ApiResult<axum::Json<OkResponse>> {
    // Holding the gate: no send can add a job between the busy check and the delete.
    let _gate = st.gate.lock().await;
    let sid = id.clone();
    let (exists, active) = db(&st, move |s| {
        let exists = s.get_session(&sid)?.is_some();
        let active = if exists { s.list_jobs(Some(&sid), Some(true))?.len() } else { 0 };
        Ok((exists, active))
    })
    .await?;
    if !exists {
        return Err(session_not_found());
    }
    if active > 0 {
        return Err(busy("В чате есть активные задачи: дождитесь их завершения"));
    }
    let sid = id.clone();
    if !db(&st, move |s| s.delete_session(&sid)).await? {
        return Err(session_not_found());
    }
    if q.delete_assets.unwrap_or(true) {
        let assets = st.assets.clone();
        let sid = id.clone();
        match tokio::task::spawn_blocking(move || assets.delete_session(&sid)).await {
            Ok(Ok(())) => {}
            Ok(Err(e)) => tracing::warn!("cannot delete assets of {id}: {e}"),
            Err(e) => tracing::warn!("cannot delete assets of {id}: {e}"),
        }
    }
    *st.etags.lock().unwrap_or_else(|e| e.into_inner()) = Default::default();
    st.notify(WsMessage::SessionChanged { session_id: id, deleted: Some(true) });
    Ok(axum::Json(OkResponse { ok: true }))
}

// ----- send -----

fn invalid_params(issues: Vec<crate::catalog::Issue>) -> HttpError {
    let list: Vec<Value> =
        issues.iter().map(|i| json!({ "path": i.param.clone().unwrap_or_default(), "message": i.message, "code": i.code })).collect();
    let message = issues.first().map(|i| i.message.clone()).unwrap_or_else(|| "Некорректные параметры".into());
    let mut e = ApiError::new(ErrorCode::InvalidParams, message);
    e.details = Some(json!({ "field": "params", "issues": list }));
    HttpError(e)
}

fn ref_invalid(msg: impl Into<String>) -> ApiError {
    ApiError::new(ErrorCode::ReferenceInvalid, msg)
}

/// Places placeholder `upload:` refs for `refs` with the runner's own rule
/// (`runner::place_references`), so the daemon and the runner always agree.
/// Returns the catalog parameter of every reference (same order as `refs`) and the params with the
/// placeholders put in. Errors are `reference_invalid`.
fn place_placeholders(
    model: &crate::catalog::Model,
    params: &serde_json::Map<String, Value>,
    refs: &[SendReference],
) -> Result<(Vec<String>, serde_json::Map<String, Value>), ApiError> {
    let placeholders: Vec<String> = (0..refs.len()).map(|i| format!("upload:upl_{i:026}")).collect();
    let pairs: Vec<(Option<String>, String)> =
        refs.iter().zip(&placeholders).map(|(r, ph)| (r.field.clone(), ph.clone())).collect();
    let mut placed = params.clone();
    crate::runner::place_references(model, &mut placed, &pairs).map_err(|mut e| {
        if e.code == ErrorCode::InvalidParams {
            e.code = ErrorCode::ReferenceInvalid;
        }
        e
    })?;
    let mut fields = Vec::with_capacity(refs.len());
    for ph in &placeholders {
        let field = placed
            .iter()
            .find(|(_, v)| v.as_str() == Some(ph.as_str()) || v.as_array().is_some_and(|a| a.iter().any(|x| x.as_str() == Some(ph.as_str()))))
            .map(|(k, _)| k.clone())
            .ok_or_else(|| ref_invalid("Не удалось разместить референс"))?;
        // A field set in params cannot also be filled from references.
        if params.contains_key(&field) {
            return Err(ref_invalid(format!("Поле «{field}» задано и в params, и референсом")));
        }
        fields.push(field);
    }
    Ok((fields, placed))
}

/// Catalog parameter that receives each reference (same order as `refs`); see [`place_placeholders`].
/// The runner places `upload:<id>` values by this result (the daemon stores it in `field`).
pub fn reference_fields(
    model: &crate::catalog::Model,
    params: &serde_json::Map<String, Value>,
    refs: &[SendReference],
) -> Result<Vec<String>, ApiError> {
    place_placeholders(model, params, refs).map(|(fields, _)| fields)
}

/// Synchronous checks of a send against the catalog: reference placement, then the params with the
/// prompt and placeholders in the reference fields (the runner puts real `upload:` refs there).
/// Returns the field of every reference.
fn check_params(model: &crate::catalog::Model, req: &SendRequest, refs: &[SendReference]) -> ApiResult<Vec<String>> {
    let params = req.params.clone().unwrap_or_default();
    if params.contains_key("prompt") {
        return Err(bad_request("Промпт передаётся полем prompt, а не в params"));
    }
    let (fields, mut placed) = place_placeholders(model, &params, refs)?;
    placed.insert("prompt".into(), Value::String(req.prompt.clone()));
    match crate::catalog::validate(model, &placed)? {
        Ok(()) => Ok(fields),
        Err(issues) => Err(invalid_params(issues)),
    }
}

async fn send(
    State(st): State<AppState>,
    Path(id): Path<String>,
    peer: Peer,
    headers: HeaderMap,
    ApiJson(mut req): ApiJson<SendRequest>,
) -> ApiResult<(StatusCode, axum::Json<SendResponse>)> {
    if !st.accepting.load(Ordering::SeqCst) {
        return Err(HttpError::new(ErrorCode::ServiceUnavailable, "Демон завершает работу"));
    }
    // Header Idempotency-Key and body clientRequestId mean the same; the body wins.
    if req.client_request_id.is_none() {
        req.client_request_id = headers
            .get(HeaderName::from_static("idempotency-key"))
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
    }
    if req.client_request_id.as_ref().is_some_and(|k| k.len() > 128) {
        return Err(bad_request("Слишком длинный ключ идемпотентности"));
    }
    // A repeated send answers with the stored response before anything is re-read or re-checked:
    // its reference files may be gone, the catalog may have changed, the job exists anyway.
    let sid = id.clone();
    let key = req.client_request_id.clone();
    let replay = db(&st, move |s| match key {
        Some(k) if s.get_session(&sid)?.is_some() => s.find_send_replay(&sid, &k),
        _ => Ok(None),
    })
    .await?;
    if let Some(resp) = replay {
        return Ok((StatusCode::ACCEPTED, axum::Json(resp)));
    }
    if req.prompt.chars().count() > MAX_PROMPT_CHARS {
        return Err(bad_request("Промпт длиннее 20 000 символов"));
    }
    let refs = req.references.clone().unwrap_or_default();
    if refs.len() > MAX_REFERENCES {
        return Err(bad_request("Не больше 16 референсов"));
    }
    for r in &refs {
        let has_path = r.path.as_deref().is_some_and(|p| !p.is_empty());
        let has_data = r.data.as_deref().is_some_and(|d| !d.is_empty());
        if has_path == has_data {
            return Err(HttpError::new(ErrorCode::ReferenceInvalid, "У референса должно быть ровно одно из path или data"));
        }
        if has_data && r.mime.is_none() {
            return Err(HttpError::new(ErrorCode::ReferenceInvalid, "У референса с data нужен mime"));
        }
        if has_path && !peer.is_loopback() {
            return Err(HttpError::new(
                ErrorCode::Forbidden,
                "Локальные пути принимаются только с этого компьютера: передайте data",
            ));
        }
    }

    let sid = id.clone();
    if db(&st, move |s| s.get_session(&sid)).await?.is_none() {
        return Err(session_not_found());
    }
    // The job belongs to the account signed in now; the runner never drives it under another one.
    let auth = st.auth.status().await;
    let owner = match (auth.signed_in, auth.user, auth.server_url) {
        (true, Some(u), Some(url)) => JobOwner { user_id: u.id, server_url: url.trim_end_matches('/').to_string() },
        _ => return Err(HttpError::new(ErrorCode::NotSignedIn, "Демон не вошёл в ArgoLink")),
    };
    let catalog = st.catalog.typed()?;
    let model = catalog
        .model(&req.model)
        .ok_or_else(|| HttpError::new(ErrorCode::ModelUnknown, format!("Неизвестная модель «{}»", req.model)))?;
    let kind = if model.kind == "video" { JobKind::Video } else { JobKind::Image };
    let fields = check_params(model, &req, &refs)?;

    let mut entry_refs = Vec::with_capacity(refs.len());
    for (r, f) in refs.iter().zip(&fields) {
        let (mut entry_ref, _bytes) = st.assets.import_reference(&id, r).await?;
        entry_ref.field = Some(f.clone());
        entry_refs.push(entry_ref);
    }
    // The stored request must not carry megabytes of base64: the runner reads reference bytes from the
    // user entry (`EntryReference.ref` -> AssetStore::resolve_ref, same order) and puts them into the
    // resolved `field` of each reference.
    if let Some(list) = req.references.as_mut() {
        for ((r, e), f) in list.iter_mut().zip(&entry_refs).zip(&fields) {
            r.data = None;
            r.mime = Some(e.mime.clone());
            r.field = Some(f.clone());
        }
    }

    let resp = {
        let _gate = st.gate.lock().await;
        if !st.accepting.load(Ordering::SeqCst) {
            return Err(HttpError::new(ErrorCode::ServiceUnavailable, "Демон завершает работу"));
        }
        let sid = id.clone();
        db(&st, move |s| s.create_send_owned(&sid, &req, entry_refs, kind, Some(&owner))).await?
    };
    if !resp.replayed {
        st.runner.enqueue(&resp.local_job_id);
        st.notify(WsMessage::SessionChanged { session_id: id, deleted: None });
    }
    Ok((StatusCode::ACCEPTED, axum::Json(resp)))
}

// ----- events / assets -----

async fn events(
    State(st): State<AppState>,
    Path(id): Path<String>,
    ApiQuery(q): ApiQuery<EventsQuery>,
) -> ApiResult<axum::Json<EventsPage>> {
    if let Some(l) = q.limit {
        if l == 0 || l > EVENTS_MAX_LIMIT {
            return Err(bad_request("limit должен быть от 1 до 1000"));
        }
    }
    let page = db(&st, move |s| s.events(&id, q.after.as_deref(), q.limit.unwrap_or(0))).await?;
    page.map(axum::Json).ok_or_else(session_not_found)
}

/// Parsed `Range` header for a file of `total` bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteRange {
    /// No (usable) Range: the whole file.
    Full,
    /// Inclusive byte range.
    Partial(u64, u64),
    Unsatisfiable,
}

/// Single `bytes=` ranges only (multi-range and malformed headers are ignored -> Full).
pub fn parse_range(header: Option<&str>, total: u64) -> ByteRange {
    let Some(spec) = header.map(str::trim).and_then(|h| h.strip_prefix("bytes=")) else { return ByteRange::Full };
    if spec.contains(',') {
        return ByteRange::Full;
    }
    let Some((a, b)) = spec.trim().split_once('-') else { return ByteRange::Full };
    let (a, b) = (a.trim(), b.trim());
    if a.is_empty() {
        let Ok(n) = b.parse::<u64>() else { return ByteRange::Full };
        if n == 0 || total == 0 {
            return ByteRange::Unsatisfiable;
        }
        return ByteRange::Partial(total.saturating_sub(n), total - 1);
    }
    let Ok(start) = a.parse::<u64>() else { return ByteRange::Full };
    let end = if b.is_empty() {
        u64::MAX
    } else {
        match b.parse::<u64>() {
            Ok(e) if e >= start => e,
            _ => return ByteRange::Full,
        }
    };
    if start >= total {
        return ByteRange::Unsatisfiable;
    }
    ByteRange::Partial(start, end.min(total - 1))
}

fn sha256_file(path: &FsPath) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// sha256 of an asset file, cached by (path, size, mtime).
async fn etag_of(st: &AppState, path: &PathBuf, meta: &std::fs::Metadata) -> ApiResult<String> {
    let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
    let size = meta.len();
    if let Some((s, m, sha)) = st.etags.lock().unwrap_or_else(|e| e.into_inner()).get(path) {
        if *s == size && *m == mtime {
            return Ok(sha.clone());
        }
    }
    let p = path.clone();
    let sha = tokio::task::spawn_blocking(move || sha256_file(&p))
        .await
        .map_err(|e| HttpError::from(anyhow::anyhow!("hash task failed: {e}")))?
        .map_err(|_| HttpError::new(ErrorCode::AssetNotFound, "Файл не найден"))?;
    st.etags.lock().unwrap_or_else(|e| e.into_inner()).insert(path.clone(), (size, mtime, sha.clone()));
    Ok(sha)
}

async fn asset(
    State(st): State<AppState>,
    Path((id, r)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let sid = id.clone();
    if db(&st, move |s| s.get_session(&sid)).await?.is_none() {
        return Err(session_not_found());
    }
    let asset_not_found = || HttpError::new(ErrorCode::AssetNotFound, "Файл не найден");
    let (path, mime) = st.assets.resolve_ref(&id, &r).ok_or_else(asset_not_found)?;
    let meta = tokio::fs::metadata(&path).await.map_err(|_| asset_not_found())?;
    let total = meta.len();
    let sha = etag_of(&st, &path, &meta).await?;
    let etag = format!("\"{sha}\"");

    let if_none_match = headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok());
    if if_none_match.is_some_and(|v| v.split(',').any(|t| t.trim() == etag || t.trim() == "*")) {
        let mut resp = StatusCode::NOT_MODIFIED.into_response();
        resp.headers_mut().insert(header::ETAG, HeaderValue::from_str(&etag).unwrap_or(HeaderValue::from_static("")));
        return Ok(resp);
    }

    // If-Range with another validator -> the whole (changed) file.
    let if_range_ok = headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok()).is_none_or(|v| v.trim() == etag);
    let range_header = if if_range_ok { headers.get(header::RANGE).and_then(|v| v.to_str().ok()) } else { None };
    let (status, start, len) = match parse_range(range_header, total) {
        ByteRange::Full => (StatusCode::OK, 0, total),
        ByteRange::Partial(a, b) => (StatusCode::PARTIAL_CONTENT, a, b - a + 1),
        ByteRange::Unsatisfiable => {
            let mut resp =
                HttpError::new(ErrorCode::RangeNotSatisfiable, "Запрошенный диапазон вне файла").into_response();
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{total}")) {
                resp.headers_mut().insert(header::CONTENT_RANGE, v);
            }
            return Ok(resp);
        }
    };

    let mut file = tokio::fs::File::open(&path).await.map_err(|_| asset_not_found())?;
    if start > 0 {
        file.seek(std::io::SeekFrom::Start(start)).await.map_err(|e| HttpError::from(anyhow::Error::from(e)))?;
    }
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(file.take(len)));
    let mut resp = Response::new(body);
    *resp.status_mut() = status;
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_str(&mime).unwrap_or(HeaderValue::from_static("application/octet-stream")));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(len));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=31536000, immutable"));
    if let Ok(v) = HeaderValue::from_str(&etag) {
        h.insert(header::ETAG, v);
    }
    if status == StatusCode::PARTIAL_CONTENT {
        if let Ok(v) = HeaderValue::from_str(&format!("bytes {}-{}/{}", start, start + len - 1, total)) {
            h.insert(header::CONTENT_RANGE, v);
        }
    }
    Ok(resp)
}

// ----- jobs -----

async fn jobs_list(State(st): State<AppState>, ApiQuery(q): ApiQuery<JobsQuery>) -> ApiResult<axum::Json<LocalJobList>> {
    let items = db(&st, move |s| s.list_jobs(q.session_id.as_deref(), q.active)).await?;
    Ok(axum::Json(LocalJobList { items }))
}

async fn job_get(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<axum::Json<LocalJob>> {
    db(&st, move |s| s.get_job(&id)).await?.map(axum::Json).ok_or_else(job_not_found)
}

async fn job_cancel(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<axum::Json<LocalJob>> {
    let jid = id.clone();
    if db(&st, move |s| s.get_job(&jid)).await?.is_none() {
        return Err(job_not_found());
    }
    let job = st.runner.cancel(&id).await.map_err(upstream)?;
    Ok(axum::Json(job))
}

async fn job_retry_download(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<axum::Json<LocalJob>> {
    let jid = id.clone();
    if db(&st, move |s| s.get_job(&jid)).await?.is_none() {
        return Err(job_not_found());
    }
    // Same gate as session delete: its "no active job" check and the delete stay atomic against a
    // download that is restarted here.
    let _gate = st.gate.lock().await;
    let job = st.runner.retry_download(&id).await.map_err(upstream)?;
    Ok(axum::Json(job))
}

// ----- settings / shutdown -----

async fn current_settings(st: &AppState) -> DaemonSettings {
    let cfg = st.cfg.read().await;
    DaemonSettings {
        allow_remote: cfg.allow_remote,
        bind: cfg.bind.clone(),
        port: cfg.port,
        server_url: cfg.server_url.clone(),
        assets_dir: st.assets.root().display().to_string(),
        version: crate::VERSION.to_string(),
        listening: st.net.listening.to_string(),
    }
}

async fn settings_get(State(st): State<AppState>) -> axum::Json<DaemonSettings> {
    axum::Json(current_settings(&st).await)
}

const SETTINGS_KEYS: [&str; 4] = ["allowRemote", "bind", "port", "serverUrl"];

async fn settings_put(
    State(st): State<AppState>,
    ApiJson(raw): ApiJson<Value>,
) -> ApiResult<axum::Json<DaemonSettingsUpdateResponse>> {
    let Some(obj) = raw.as_object() else { return Err(bad_request("Ожидался JSON-объект")) };
    if obj.is_empty() {
        return Err(bad_request("Нет изменяемых настроек"));
    }
    if let Some(k) = obj.keys().find(|k| !SETTINGS_KEYS.contains(&k.as_str())) {
        return Err(bad_request(format!("Неизвестная настройка «{k}»")));
    }
    let upd: DaemonSettingsUpdate =
        serde_json::from_value(raw.clone()).map_err(|e| bad_request(format!("Некорректные настройки: {e}")))?;
    if let Some(b) = &upd.bind {
        if b.is_empty() || b.len() > 64 || b.parse::<IpAddr>().is_err() {
            return Err(bad_request("bind должен быть IP-адресом (например, 127.0.0.1 или 0.0.0.0)"));
        }
    }
    if let Some(p) = upd.port {
        if p < 1024 {
            return Err(bad_request("port должен быть от 1024 до 65535"));
        }
    }
    if let Some(u) = &upd.server_url {
        let ok = url::Url::parse(u).is_ok_and(|x| x.scheme() == "http" || x.scheme() == "https");
        if !ok {
            return Err(bad_request("serverUrl должен быть адресом http:// или https://"));
        }
    }

    let server_changed = {
        let cfg = st.cfg.read().await;
        upd.server_url.as_deref().is_some_and(|u| cfg.server_url.as_deref().is_none_or(|c| !same_url(c, u)))
    };
    // Lock order: gate, then cfg (send never takes cfg under the gate).
    let _gate = if server_changed { Some(st.gate.lock().await) } else { None };
    if server_changed && active_jobs(&st).await? > 0 {
        return Err(busy("Есть активные задачи: сменить сервер можно после их завершения"));
    }
    if server_changed {
        // Logout goes to the old server, then the client is pointed at the new one.
        st.auth.sign_out().await;
        *st.budget.lock().await = None;
        if let (Some(r), Some(u)) = (&st.retarget, &upd.server_url) {
            r(u).map_err(|e| bad_request(format!("Некорректный serverUrl: {e}")))?;
        }
    }

    let restart_required = {
        let mut cfg = st.cfg.write().await;
        let mut next = cfg.clone();
        if let Some(v) = upd.allow_remote {
            next.allow_remote = v;
        }
        if let Some(v) = &upd.bind {
            next.bind = v.clone();
        }
        if let Some(v) = upd.port {
            next.port = v;
        }
        if let Some(v) = &upd.server_url {
            next.server_url = Some(v.clone());
        }
        let dir = st.dir.clone();
        let to_save = next.clone();
        tokio::task::spawn_blocking(move || to_save.save(&dir))
            .await
            .map_err(|e| HttpError::from(anyhow::anyhow!("config task failed: {e}")))??;
        *cfg = next;
        cfg.allow_remote != st.net.allow_remote || cfg.listen_addr() != st.net.listening
    };
    Ok(axum::Json(DaemonSettingsUpdateResponse { settings: current_settings(&st).await, restart_required }))
}

async fn shutdown(State(st): State<AppState>) -> (StatusCode, axum::Json<OkResponse>) {
    tracing::warn!("shutdown requested over HTTP");
    st.accepting.store(false, Ordering::SeqCst);
    st.shutdown.cancel();
    (StatusCode::ACCEPTED, axum::Json(OkResponse { ok: true }))
}

async fn shutdown_idle(State(st): State<AppState>) -> ApiResult<(StatusCode, axum::Json<OkResponse>)> {
    // The gate makes "no active jobs" and "no new sends" one atomic step.
    let _gate = st.gate.lock().await;
    if active_jobs(&st).await? > 0 {
        return Err(busy("Есть активные задачи: демон не остановлен"));
    }
    tracing::warn!("idle shutdown requested over HTTP");
    st.accepting.store(false, Ordering::SeqCst);
    st.shutdown.cancel();
    Ok((StatusCode::ACCEPTED, axum::Json(OkResponse { ok: true })))
}
