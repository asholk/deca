// Device session of the daemon/CLI: session.json + session.lock, single-flight refresh
// (daemon-modules.md "auth.rs"). The access token lives in memory only.
//
// Wire structs (`TokenResponse`, `AuthStatus`, `DeviceRequest`) are read and built through their
// JSON form (`TokenFields`, `Snapshot::to_status`), so this module does not depend on how the wire
// module models their fields.
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tokio::sync::{Mutex, broadcast};

use crate::client::ServerApi;
use crate::error::{ApiError, ErrorCode};
use crate::wire::{AuthStatus, DeviceRequest, TokenResponse, UserSummary};

mod login;
mod store;

pub use login::{LOGIN_TIMEOUT, LoginError, LoginFlow, login_via_browser, pkce_challenge};
pub use store::{LOCK_FILE, SESSION_FILE, SessionLock, write_atomic};

/// Refresh when less than this is left on the access token.
const REFRESH_MARGIN: Duration = Duration::from_secs(60);
/// Best-effort server calls on sign-out must not hang the caller.
const BEST_EFFORT_TIMEOUT: Duration = Duration::from_secs(5);

fn default_kind() -> String {
    "device".to_string()
}

/// Persisted session.json (device session only).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSession {
    pub server_url: String,
    pub refresh_token: String,
    pub session_id: String,
    pub user: UserSummary,
    pub is_admin: bool,
    /// RFC3339.
    pub saved_at: String,
    /// Always "device" for files written by this module.
    #[serde(default = "default_kind")]
    pub session_kind: String,
}

/// The fields of a server `TokenResponse` that this module needs.
#[derive(Debug, Clone)]
pub struct TokenFields {
    pub access_token: String,
    pub expires_in: u64,
    pub refresh_token: String,
    pub session_id: String,
    pub session_kind: String,
    pub user: UserSummary,
    pub is_admin: bool,
}

impl TokenFields {
    pub fn from_response(resp: &TokenResponse) -> Result<TokenFields, ApiError> {
        let bad = |what: &str| ApiError::new(ErrorCode::InternalError, format!("некорректный ответ сервера: {what}"));
        let v = serde_json::to_value(resp).map_err(|_| bad("TokenResponse"))?;
        let text = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_owned).ok_or_else(|| bad(key));
        Ok(TokenFields {
            access_token: text("accessToken")?,
            expires_in: v.get("expiresIn").and_then(Value::as_u64).unwrap_or(3600).max(1),
            refresh_token: text("refreshToken")?,
            session_id: text("sessionId")?,
            session_kind: text("sessionKind").unwrap_or_else(|_| default_kind()),
            user: serde_json::from_value(v.get("user").cloned().unwrap_or(Value::Null)).map_err(|_| bad("user"))?,
            is_admin: v.get("isAdmin").and_then(Value::as_bool).unwrap_or(false),
        })
    }
}

struct Active {
    server_url: String,
    refresh_token: String,
    session_id: String,
    user: UserSummary,
    is_admin: bool,
    saved_at: String,
    access_token: Option<String>,
    access_expires_at: Instant,
}

impl Active {
    fn from_stored(s: StoredSession) -> Active {
        Active {
            server_url: s.server_url,
            refresh_token: s.refresh_token,
            session_id: s.session_id,
            user: s.user,
            is_admin: s.is_admin,
            saved_at: s.saved_at,
            access_token: None,
            access_expires_at: Instant::now(),
        }
    }

    fn to_stored(&self) -> StoredSession {
        StoredSession {
            server_url: self.server_url.clone(),
            refresh_token: self.refresh_token.clone(),
            session_id: self.session_id.clone(),
            user: self.user.clone(),
            is_admin: self.is_admin,
            saved_at: self.saved_at.clone(),
            session_kind: default_kind(),
        }
    }

    fn token_is_fresh(&self) -> bool {
        self.access_token.is_some() && self.access_expires_at > Instant::now() + REFRESH_MARGIN
    }

    fn user_id(&self) -> Option<String> {
        serde_json::to_value(&self.user).ok()?.get("id")?.as_str().map(str::to_owned)
    }
}

#[derive(Clone)]
struct LastError {
    code: ErrorCode,
    message: String,
    at: String,
}

/// What `status()` reports; kept outside the async mutex so `status()` never waits for a refresh.
#[derive(Clone, Default)]
struct Snapshot {
    user: Option<Value>,
    server_url: Option<String>,
    session_id: Option<String>,
    since: Option<String>,
    last_error: Option<LastError>,
}

impl Snapshot {
    fn of(active: Option<&Active>, last_error: Option<LastError>) -> Snapshot {
        match active {
            Some(a) => Snapshot {
                user: serde_json::to_value(&a.user).ok(),
                server_url: Some(a.server_url.clone()),
                session_id: Some(a.session_id.clone()),
                since: Some(a.saved_at.clone()),
                last_error,
            },
            None => Snapshot { last_error, ..Snapshot::default() },
        }
    }

    fn to_status(&self) -> AuthStatus {
        let last_error = self.last_error.as_ref().map(|e| json!({ "code": e.code.as_str(), "message": e.message, "at": e.at }));
        let v = json!({
            "signedIn": self.session_id.is_some(),
            "user": self.user,
            "serverUrl": self.server_url,
            "sessionId": self.session_id,
            "since": self.since,
            "lastError": last_error,
        });
        // The wire type is a plain serde struct whose JSON form is exactly this object.
        serde_json::from_value(v).expect("AuthStatus has the DaemonAuthStatus JSON shape")
    }
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn not_signed_in() -> ApiError {
    ApiError::new(ErrorCode::NotSignedIn, "Вход не выполнен. Выполните argolink login")
}

/// Refresh errors that mean the device session is gone for good.
fn is_session_dead(e: &ApiError) -> bool {
    matches!(e.code, ErrorCode::InvalidGrant | ErrorCode::Unauthorized | ErrorCode::UserDisabled)
}

fn local_hostname() -> String {
    let name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "argolink-host".to_string());
    name.chars().take(255).collect()
}

/// Which token a caller needs.
enum Want<'a> {
    /// Any token with enough life left.
    Valid,
    /// Always refresh (contract `force`).
    Force,
    /// The server rejected this token: refresh unless somebody already replaced it.
    ReplaceStale(&'a str),
}

pub struct SessionManager {
    api: Arc<dyn ServerApi>,
    dir: PathBuf,
    /// Held across a refresh: this is what makes it single-flight.
    state: Mutex<Option<Active>>,
    snapshot: std::sync::Mutex<Snapshot>,
    events: broadcast::Sender<AuthStatus>,
    /// Keeps `session.lock` for the lifetime of the manager.
    _lock: SessionLock,
}

impl SessionManager {
    /// Takes `session.lock` (error when another process holds it) and reads `session.json`.
    pub fn load(dir: &Path, api: Arc<dyn ServerApi>) -> anyhow::Result<Self> {
        let lock = SessionLock::try_acquire(dir)?;
        let active = store::read_session(dir)?.map(Active::from_stored);
        let snapshot = Snapshot::of(active.as_ref(), None);
        let (events, _) = broadcast::channel(16);
        Ok(SessionManager {
            api,
            dir: dir.to_path_buf(),
            state: Mutex::new(active),
            snapshot: std::sync::Mutex::new(snapshot),
            events,
            _lock: lock,
        })
    }

    /// Single-flight: holds the mutex across the refresh; refreshes if < 60 s left or `force`.
    /// invalid_grant/unauthorized/user_disabled from refresh -> deletes session.json, status signed out
    /// with last_error, returns ApiError(409, NotSignedIn).
    pub async fn access_token(&self, force: bool) -> Result<String, ApiError> {
        self.token_for(if force { Want::Force } else { Want::Valid }).await
    }

    /// Calls `f`; on 401 from the server forces one refresh and retries once.
    pub async fn with_token<T, F, Fut>(&self, f: F) -> Result<T, ApiError>
    where
        F: Fn(String) -> Fut,
        Fut: Future<Output = Result<T, ApiError>>,
    {
        let token = self.access_token(false).await?;
        match f(token.clone()).await {
            Err(e) if e.status == 401 || e.code == ErrorCode::Unauthorized => {
                let fresh = self.token_for(Want::ReplaceStale(&token)).await?;
                f(fresh).await
            }
            other => other,
        }
    }

    /// POST /api/auth: create_device_session(access_token, {machineId, hostname, clientVersion}) and persist.
    /// Replaces the current session (another user's old device session is logged out best-effort).
    pub async fn hand_over(&self, server_url: &str, access_token: &str, machine_id: &str) -> Result<AuthStatus, ApiError> {
        let server_url = normalize_server_url(server_url)?;
        let req: DeviceRequest = serde_json::from_value(json!({
            "machineId": machine_id,
            "hostname": local_hostname(),
            "clientVersion": crate::VERSION,
        }))
        .map_err(|e| ApiError::new(ErrorCode::InternalError, format!("DeviceRequest: {e}")))?;

        let mut slot = self.state.lock().await;
        let resp = self.api.create_device_session(access_token, &req).await?;
        let t = TokenFields::from_response(&resp)?;
        if t.session_kind != "device" {
            return Err(ApiError::new(ErrorCode::InternalError, "сервер вернул сессию не вида device"));
        }
        let new = Active {
            server_url,
            refresh_token: t.refresh_token,
            session_id: t.session_id,
            user: t.user,
            is_admin: t.is_admin,
            saved_at: now_rfc3339(),
            access_token: Some(t.access_token),
            access_expires_at: Instant::now() + Duration::from_secs(t.expires_in),
        };
        store::save_session(&self.dir, &new.to_stored())
            .map_err(|e| ApiError::new(ErrorCode::InternalError, format!("не удалось сохранить session.json: {e}")))?;
        let new_user = new.user_id();
        let new_server_url = new.server_url.clone();
        let old = slot.replace(new);
        let status = self.publish(slot.as_ref(), None);

        // On the same server the device session of the same (user, machine) was already replaced;
        // another user's session, or any session of another server, needs an explicit logout - sent
        // to the server that issued it (the shared client may already point at the new one).
        if let Some(old) = old {
            let same_server = crate::client::same_server_url(&old.server_url, &new_server_url);
            if !same_server || old.user_id() != new_user {
                let api = self.api_at(&old.server_url);
                let _ = tokio::time::timeout(BEST_EFFORT_TIMEOUT, api.logout(&old.refresh_token)).await;
            }
        }
        Ok(status)
    }

    /// Best-effort logout, delete session.json.
    pub async fn sign_out(&self) -> AuthStatus {
        let mut slot = self.state.lock().await;
        if let Some(old) = slot.take() {
            let api = self.api_at(&old.server_url);
            let _ = tokio::time::timeout(BEST_EFFORT_TIMEOUT, api.logout(&old.refresh_token)).await;
        }
        store::delete_session(&self.dir);
        self.publish(None, None)
    }

    pub async fn status(&self) -> AuthStatus {
        self.snapshot.lock().unwrap().to_status()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AuthStatus> {
        self.events.subscribe()
    }

    async fn token_for(&self, want: Want<'_>) -> Result<String, ApiError> {
        let mut slot = self.state.lock().await;
        let Some(active) = slot.as_ref() else { return Err(not_signed_in()) };
        if active.token_is_fresh() {
            let current = active.access_token.as_deref().unwrap_or_default();
            match want {
                Want::Valid => return Ok(current.to_string()),
                Want::ReplaceStale(stale) if current != stale => return Ok(current.to_string()),
                _ => {}
            }
        }
        self.refresh_locked(&mut slot).await
    }

    /// Runs the refresh while the caller holds the state mutex.
    async fn refresh_locked(&self, slot: &mut Option<Active>) -> Result<String, ApiError> {
        let Some(active) = slot.as_mut() else { return Err(not_signed_in()) };
        let api = self.api_at(&active.server_url);
        match api.refresh(&active.refresh_token).await {
            Ok(resp) => {
                let t = TokenFields::from_response(&resp)?;
                active.refresh_token = t.refresh_token;
                active.session_id = t.session_id;
                active.user = t.user;
                active.is_admin = t.is_admin;
                // The rotated refresh token must be on disk before the new access token is used.
                if let Err(e) = store::save_session(&self.dir, &active.to_stored()) {
                    tracing::error!("cannot persist the rotated refresh token: {e}");
                }
                active.access_token = Some(t.access_token.clone());
                active.access_expires_at = Instant::now() + Duration::from_secs(t.expires_in);
                Ok(t.access_token)
            }
            Err(e) if is_session_dead(&e) => {
                store::delete_session(&self.dir);
                *slot = None;
                self.publish(None, Some(LastError { code: e.code, message: e.message, at: now_rfc3339() }));
                Err(not_signed_in())
            }
            Err(e) => Err(e),
        }
    }

    /// Client of the server that issued a session (refresh tokens never go to another server).
    fn api_at(&self, server_url: &str) -> Arc<dyn ServerApi> {
        self.api.for_server(server_url).unwrap_or_else(|| self.api.clone())
    }

    /// Updates the status snapshot and notifies subscribers.
    fn publish(&self, active: Option<&Active>, last_error: Option<LastError>) -> AuthStatus {
        let snap = Snapshot::of(active, last_error);
        let status = snap.to_status();
        *self.snapshot.lock().unwrap() = snap;
        let _ = self.events.send(status.clone());
        status
    }
}

/// Accepts http(s) URLs only; strips a trailing slash.
fn normalize_server_url(s: &str) -> Result<String, ApiError> {
    let bad = || ApiError::new(ErrorCode::BadRequest, "некорректный адрес сервера");
    let url = url::Url::parse(s.trim()).map_err(|_| bad())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(bad());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// Finishes `argolink login` when no daemon is running: turns the CLI session obtained from the
/// browser flow into a device session of this machine (persisted by `hand_over`) and then logs
/// the temporary CLI session out.
pub async fn complete_standalone_login(
    manager: &SessionManager,
    api: &dyn ServerApi,
    server_url: &str,
    machine_id: &str,
    cli_tokens: &TokenResponse,
) -> Result<AuthStatus, ApiError> {
    let t = TokenFields::from_response(cli_tokens)?;
    let status = manager.hand_over(server_url, &t.access_token, machine_id).await?;
    let _ = tokio::time::timeout(BEST_EFFORT_TIMEOUT, api.logout(&t.refresh_token)).await;
    Ok(status)
}
