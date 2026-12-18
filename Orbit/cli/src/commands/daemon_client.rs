// HTTP client of the CLI to the local daemon (http://127.0.0.1:<port>, Bearer = config token),
// plus the "no daemon" fallbacks that talk to the gateway server directly.
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::{Method, RequestBuilder, Response};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::io::AsyncWriteExt;

use crate::auth::{SESSION_FILE, SessionManager, StoredSession};
use crate::client::{HttpServerApi, error_from_response};
use crate::config::Config;
use crate::error::{ApiError, CliError, ErrorCode};
use crate::wire::{
    AuthHandOverRequest, AuthStatus, CatalogCached, DaemonHealth, EventsPage, JobsQuery, LocalJob, LocalJobList, MeResponse,
    SendRequest, SendResponse, SessionCreateRequest, SessionInfo, SessionList, UsageListResponse, UsageQuery,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// Local calls are fast; `send` with embedded references may carry up to 100 MiB, hence the generous total.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

/// Header value of X-ArgoLink-Client for direct server calls from the CLI.
pub fn client_header() -> String {
    format!("cli/{}", crate::VERSION)
}

/// Client of the local daemon API (contracts/daemon.schema.json).
#[derive(Debug, Clone)]
pub struct DaemonClient {
    http: reqwest::Client,
    base: String,
    token: String,
}

impl DaemonClient {
    /// Daemon on `127.0.0.1:<config.port>` authenticated with the config token.
    pub fn new(cfg: &Config) -> Result<Self, CliError> {
        Self::with_base(format!("http://127.0.0.1:{}", cfg.port), cfg.token.clone())
    }

    /// Loads (or creates) config.json from `dir` and builds the client.
    pub fn from_dir(dir: &Path) -> Result<Self, CliError> {
        Self::new(&Config::load_or_create(dir)?)
    }

    pub fn with_base(base: impl Into<String>, token: impl Into<String>) -> Result<Self, CliError> {
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .no_proxy()
            .build()
            .map_err(|e| CliError::Other(anyhow::anyhow!("не удалось создать HTTP-клиент: {e}")))?;
        Ok(DaemonClient { http, base: base.into().trim_end_matches('/').to_string(), token: token.into() })
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    fn req(&self, method: Method, path: &str) -> RequestBuilder {
        self.http.request(method, format!("{}{}", self.base, path)).bearer_auth(&self.token)
    }

    /// Sends; a refused/timed-out connection means "no daemon".
    async fn send(&self, b: RequestBuilder) -> Result<Response, CliError> {
        b.send().await.map_err(|e| {
            if e.is_connect() {
                CliError::DaemonNotRunning
            } else if e.is_timeout() {
                CliError::Api(ApiError::new(ErrorCode::UpstreamTimeout, "Демон не ответил вовремя"))
            } else {
                CliError::Other(anyhow::anyhow!("ошибка обращения к демону: {e}"))
            }
        })
    }

    async fn check(&self, resp: Response) -> Result<Response, CliError> {
        if resp.status().is_success() {
            Ok(resp)
        } else {
            Err(CliError::Api(error_from_response(resp).await))
        }
    }

    async fn json<T: DeserializeOwned>(&self, b: RequestBuilder) -> Result<T, CliError> {
        let resp = self.send(b).await?;
        let resp = self.check(resp).await?;
        resp.json::<T>().await.map_err(|e| {
            CliError::Api(ApiError::new(ErrorCode::InternalError, format!("Некорректный ответ демона: {e}")))
        })
    }

    async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, CliError> {
        self.json(self.req(Method::GET, path)).await
    }

    async fn get_query<T: DeserializeOwned, Q: Serialize>(&self, path: &str, q: &Q) -> Result<T, CliError> {
        self.json(self.req(Method::GET, path).query(q)).await
    }

    async fn post<T: DeserializeOwned, B: Serialize>(&self, path: &str, body: &B) -> Result<T, CliError> {
        self.json(self.req(Method::POST, path).json(body)).await
    }

    /// GET /health. "Connection refused" is `CliError::DaemonNotRunning`; a listener that does not answer like an
    /// ArgoLink daemon is a plain error.
    pub async fn health(&self) -> Result<DaemonHealth, CliError> {
        let h: DaemonHealth = self.get("/health").await.map_err(|e| match e {
            CliError::Api(a) if a.code == ErrorCode::InternalError => CliError::Other(anyhow::anyhow!(
                "по адресу {} отвечает не демон ArgoLink (порт занят другим приложением?)",
                self.base
            )),
            other => other,
        })?;
        if h.api_version != 1 {
            return Err(CliError::Other(anyhow::anyhow!(
                "версия API демона ({}) не поддерживается этой версией argolink",
                h.api_version
            )));
        }
        Ok(h)
    }

    /// Same as `health()`; named for call sites that only need the "daemon must run" check.
    pub async fn require_running(&self) -> Result<DaemonHealth, CliError> {
        self.health().await
    }

    pub async fn is_running(&self) -> bool {
        self.health().await.is_ok()
    }

    // ---- auth / account

    pub async fn auth_status(&self) -> Result<AuthStatus, CliError> {
        self.get("/api/auth").await
    }

    /// POST /api/auth (loopback only).
    pub async fn hand_over(&self, req: &AuthHandOverRequest) -> Result<AuthStatus, CliError> {
        self.post("/api/auth", req).await
    }

    /// DELETE /api/auth[?force=true].
    pub async fn sign_out(&self, force: bool) -> Result<AuthStatus, CliError> {
        let b = self.req(Method::DELETE, "/api/auth");
        self.json(if force { b.query(&[("force", "true")]) } else { b }).await
    }

    /// GET /api/budget (proxy of the server /api/me).
    pub async fn me(&self) -> Result<MeResponse, CliError> {
        self.get("/api/budget").await
    }

    /// GET /api/usage: proxy of the server /api/usage. This route is not in daemon.schema.json yet; the CLI cannot
    /// call the server itself while the daemon owns the session.
    pub async fn usage(&self, q: &UsageQuery) -> Result<UsageListResponse, CliError> {
        self.get_query("/api/usage", q).await
    }

    pub async fn catalog(&self) -> Result<CatalogCached, CliError> {
        self.get("/api/catalog").await
    }

    // ---- sessions

    pub async fn sessions(&self) -> Result<SessionList, CliError> {
        self.get("/api/sessions").await
    }

    pub async fn create_session(&self, req: &SessionCreateRequest) -> Result<SessionInfo, CliError> {
        self.post("/api/sessions", req).await
    }

    pub async fn send_message(&self, session_id: &str, req: &SendRequest) -> Result<SendResponse, CliError> {
        self.post(&format!("/api/sessions/{}/send", seg(session_id)), req).await
    }

    pub async fn events(&self, session_id: &str, after: Option<&str>) -> Result<EventsPage, CliError> {
        let b = self.req(Method::GET, &format!("/api/sessions/{}/events", seg(session_id)));
        self.json(match after {
            Some(a) => b.query(&[("after", a)]),
            None => b,
        })
        .await
    }

    /// GET /api/sessions/:id/events with an explicit page size (1..=1000).
    pub async fn events_page(&self, session_id: &str, after: Option<&str>, limit: u32) -> Result<EventsPage, CliError> {
        let b = self
            .req(Method::GET, &format!("/api/sessions/{}/events", seg(session_id)))
            .query(&[("limit", limit.to_string())]);
        self.json(match after {
            Some(a) => b.query(&[("after", a)]),
            None => b,
        })
        .await
    }

    /// Streams a downloaded result of a session into `dest` (created/truncated); returns the byte count.
    pub async fn save_asset(&self, session_id: &str, asset_ref: &str, dest: &Path) -> Result<u64, CliError> {
        let path = format!("/api/sessions/{}/assets/{}", seg(session_id), seg(asset_ref));
        let resp = self.send(self.req(Method::GET, &path)).await?;
        let resp = self.check(resp).await?;
        let io_err = |e: std::io::Error| CliError::Other(anyhow::anyhow!("не удалось записать {}: {e}", dest.display()));
        let mut file = tokio::fs::File::create(dest).await.map_err(io_err)?;
        let mut stream = resp.bytes_stream();
        let mut total = 0u64;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| CliError::Other(anyhow::anyhow!("обрыв загрузки результата: {e}")))?;
            total += chunk.len() as u64;
            file.write_all(&chunk).await.map_err(io_err)?;
        }
        file.flush().await.map_err(io_err)?;
        Ok(total)
    }

    // ---- jobs

    pub async fn jobs(&self, q: &JobsQuery) -> Result<LocalJobList, CliError> {
        self.get_query("/api/jobs", q).await
    }

    pub async fn job(&self, local_job_id: &str) -> Result<LocalJob, CliError> {
        self.get(&format!("/api/jobs/{}", seg(local_job_id))).await
    }

    pub async fn retry_download(&self, local_job_id: &str) -> Result<LocalJob, CliError> {
        self.post(&format!("/api/jobs/{}/retry-download", seg(local_job_id)), &serde_json::json!({})).await
    }

    /// Finds a local job by local id (`lj_...`) or by server job id (`job_...`).
    pub async fn find_job(&self, id: &str) -> Result<LocalJob, CliError> {
        if id.starts_with("lj_") {
            return self.job(id).await;
        }
        let list = self.jobs(&JobsQuery::default()).await?;
        list.items
            .into_iter()
            .find(|j| j.server_job_id.as_deref() == Some(id) || j.id == id)
            .ok_or_else(|| CliError::Api(ApiError::new(ErrorCode::JobNotFound, format!("Задача «{id}» не найдена в демоне"))))
    }
}

/// Percent-encodes a path segment (ids are URL-safe already; safety net).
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

/// Catalog without a daemon round trip: the cache file the daemon keeps (`catalog.json`), else the embedded one.
pub fn load_catalog(dir: &Path) -> Result<crate::catalog::Catalog, CliError> {
    crate::catalog::CatalogCache::new(dir.join("catalog.json")).typed().map_err(CliError::Other)
}

/// Standalone access to the server (no daemon running): the stored device session behind `session.lock`.
pub struct DirectServer {
    pub manager: SessionManager,
    pub api: Arc<HttpServerApi>,
}

impl DirectServer {
    /// Fails with not_signed_in when there is no session.json, and with a plain error when another process
    /// holds `session.lock`.
    pub fn open(dir: &Path) -> Result<DirectServer, CliError> {
        let path = dir.join(SESSION_FILE);
        let not_signed_in = || CliError::Api(ApiError::new(ErrorCode::NotSignedIn, "Вы не вошли в ArgoLink"));
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(not_signed_in()),
            Err(e) => return Err(CliError::Other(anyhow::anyhow!("не удалось прочитать {}: {e}", path.display()))),
        };
        let stored: StoredSession = serde_json::from_str(&text)
            .map_err(|e| CliError::Other(anyhow::anyhow!("{} повреждён: {e}", path.display())))?;
        let base = url::Url::parse(&stored.server_url)
            .map_err(|e| CliError::Other(anyhow::anyhow!("некорректный адрес сервера в session.json: {e}")))?;
        let api = Arc::new(HttpServerApi::new(base, client_header())?);
        let manager = SessionManager::load(dir, api.clone())
            .map_err(|e| CliError::Other(e.context("сессию использует другой процесс (запущен ли `argolink serve`?)")))?;
        Ok(DirectServer { manager, api })
    }
}

/// `GET /api/me`: through the daemon when it runs, else straight to the server.
pub async fn fetch_me(dir: &Path) -> Result<MeResponse, CliError> {
    use crate::client::ServerApi;
    let client = DaemonClient::from_dir(dir)?;
    match client.me().await {
        Err(CliError::DaemonNotRunning) => {
            let direct = DirectServer::open(dir)?;
            let api = direct.api.clone();
            let me = direct
                .manager
                .with_token(|at| {
                    let api = api.clone();
                    async move { api.me(&at).await }
                })
                .await?;
            Ok(me)
        }
        other => other,
    }
}

/// `GET /api/usage`: through the daemon when it runs, else straight to the server.
pub async fn fetch_usage(dir: &Path, q: &UsageQuery) -> Result<UsageListResponse, CliError> {
    use crate::client::ServerApi;
    let client = DaemonClient::from_dir(dir)?;
    match client.usage(q).await {
        Err(CliError::DaemonNotRunning) => {
            let direct = DirectServer::open(dir)?;
            let api = direct.api.clone();
            let q = q.clone();
            let out = direct
                .manager
                .with_token(|at| {
                    let api = api.clone();
                    let q = q.clone();
                    async move { api.usage(&at, &q).await }
                })
                .await?;
            Ok(out)
        }
        other => other,
    }
}
