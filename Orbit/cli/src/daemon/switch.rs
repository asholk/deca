// Gateway client whose server URL can change at runtime (sign-in hand-over to another server,
// PUT /api/settings serverUrl). `HttpServerApi` has a fixed base URL, so this wrapper swaps it.
use std::sync::{Arc, RwLock};

use url::Url;

use crate::client::{HttpServerApi, ServerApi};
use crate::error::ApiError;
use crate::wire::*;

pub struct SwitchApi {
    inner: RwLock<Arc<HttpServerApi>>,
    client_header: String,
}

fn parse_base(url: &str) -> anyhow::Result<Url> {
    let u = Url::parse(url)?;
    if u.scheme() != "http" && u.scheme() != "https" {
        anyhow::bail!("адрес сервера должен начинаться с http:// или https://");
    }
    Ok(u)
}

impl SwitchApi {
    pub fn new(url: &str, client_header: String) -> anyhow::Result<Self> {
        let api = HttpServerApi::new(parse_base(url)?, client_header.clone())?;
        Ok(SwitchApi { inner: RwLock::new(Arc::new(api)), client_header })
    }

    /// Points every later call at `url`; calls in flight finish against the old server.
    pub fn set(&self, url: &str) -> anyhow::Result<()> {
        let api = Arc::new(HttpServerApi::new(parse_base(url)?, self.client_header.clone())?);
        *self.inner.write().unwrap_or_else(|e| e.into_inner()) = api;
        Ok(())
    }

    pub fn base(&self) -> Url {
        self.current().base().clone()
    }

    fn current(&self) -> Arc<HttpServerApi> {
        self.inner.read().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

#[async_trait::async_trait]
impl ServerApi for SwitchApi {
    /// The current client when it already points at `server_url`, else a separate client bound to it
    /// (e.g. to revoke the session of the previous server after the switch).
    fn for_server(&self, server_url: &str) -> Option<Arc<dyn ServerApi>> {
        let current = self.current();
        if crate::client::same_server_url(current.base().as_str(), server_url) {
            return Some(current);
        }
        let api = HttpServerApi::new(parse_base(server_url.trim()).ok()?, self.client_header.clone()).ok()?;
        Some(Arc::new(api))
    }
    async fn token_exchange(&self, code: &str, verifier: &str) -> Result<TokenResponse, ApiError> {
        self.current().token_exchange(code, verifier).await
    }
    async fn refresh(&self, refresh_token: &str) -> Result<TokenResponse, ApiError> {
        self.current().refresh(refresh_token).await
    }
    async fn logout(&self, refresh_token: &str) -> Result<(), ApiError> {
        self.current().logout(refresh_token).await
    }
    async fn create_device_session(&self, access_token: &str, req: &DeviceRequest) -> Result<TokenResponse, ApiError> {
        self.current().create_device_session(access_token, req).await
    }
    async fn me(&self, at: &str) -> Result<MeResponse, ApiError> {
        self.current().me(at).await
    }
    async fn catalog(&self, at: &str, if_none_match: Option<&str>) -> Result<Option<CatalogResponse>, ApiError> {
        self.current().catalog(at, if_none_match).await
    }
    async fn quote(&self, at: &str, req: &QuoteRequest) -> Result<QuoteResponse, ApiError> {
        self.current().quote(at, req).await
    }
    async fn upload(&self, at: &str, bytes: Vec<u8>, mime: &str, filename: Option<&str>) -> Result<Upload, ApiError> {
        self.current().upload(at, bytes, mime, filename).await
    }
    async fn submit_job(&self, at: &str, req: &JobSubmitRequest, idempotency_key: &str) -> Result<(Job, bool), ApiError> {
        self.current().submit_job(at, req, idempotency_key).await
    }
    async fn get_job(&self, at: &str, id: &str) -> Result<Job, ApiError> {
        self.current().get_job(at, id).await
    }
    async fn list_jobs(&self, at: &str, q: &JobListQuery) -> Result<JobListResponse, ApiError> {
        self.current().list_jobs(at, q).await
    }
    async fn cancel_job(&self, at: &str, id: &str) -> Result<Job, ApiError> {
        self.current().cancel_job(at, id).await
    }
    async fn cancel_by_key(&self, at: &str, req: &JobSubmitRequest, idempotency_key: &str) -> Result<Job, ApiError> {
        self.current().cancel_by_key(at, req, idempotency_key).await
    }
    async fn download_asset(
        &self,
        at: &str,
        id: &str,
        n: u32,
        offset: u64,
        dest: &mut tokio::fs::File,
    ) -> Result<u64, ApiError> {
        self.current().download_asset(at, id, n, offset, dest).await
    }
    async fn ack_job(&self, at: &str, id: &str) -> Result<AckResponse, ApiError> {
        self.current().ack_job(at, id).await
    }
    async fn usage(&self, at: &str, q: &UsageQuery) -> Result<UsageListResponse, ApiError> {
        self.current().usage(at, q).await
    }
}
