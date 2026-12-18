// `argolink serve`: single instance, HTTP API (contracts/daemon.schema.json), shutdown.
//
// Security model (contract "description"):
// - Host/Origin check before anything else, on every route incl. /health (DNS rebinding, foreign pages);
// - CORS preflight answered without auth; allowed origins are echoed;
// - `/health` is public, everything else needs `Authorization: Bearer <config.token>` (constant time);
// - "local" routes (sign-in hand-over/sign-out, settings, shutdown, local-path references) need a
//   loopback peer (`ConnectInfo`), otherwise 403 forbidden;
// - JSON bodies: 1 MiB, `/send` 100 MiB (base64 references).
pub mod fal;
pub mod http;
pub mod switch;
pub mod ws;

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

use anyhow::Context as _;
use tokio::sync::{Mutex, RwLock, broadcast};
use tokio_util::sync::CancellationToken;

use crate::assets::AssetStore;
use crate::auth::SessionManager;
use crate::catalog::CatalogCache;
use crate::client::ServerApi;
use crate::config::Config;
use crate::error::CliError;
use crate::runner::{Runner, RunnerOptions};
use crate::store::Store;
use crate::wire::WsMessage;

/// Database file in the config dir.
pub const DB_FILE: &str = "daemon.db";
/// Catalog cache file in the config dir.
pub const CATALOG_FILE: &str = "catalog.json";
pub const PID_FILE: &str = "daemon.pid";
pub const LOG_FILE: &str = "daemon.log";
/// The log is truncated on start when it is larger than this.
const LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
/// Catalog revalidation period (contract: "refreshed on start, every 10 min").
pub const CATALOG_REFRESH: Duration = Duration::from_secs(600);
/// Capacity of the push channel (runner job updates, session and auth changes).
const EVENTS_CAPACITY: usize = 256;
/// Hard limit for in-flight requests after a shutdown was requested.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);
/// Base URL used before any server is known (every call fails with server_unreachable).
const PLACEHOLDER_SERVER: &str = "http://127.0.0.1:9/";

/// Network parameters the daemon was started with. Settings changes apply after a restart, so
/// the Host check and `Settings.listening` use these, not the live config.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NetInfo {
    pub listening: SocketAddr,
    pub allow_remote: bool,
}

/// Points the gateway client at another server URL (hand-over / settings change).
pub type Retarget = Arc<dyn Fn(&str) -> anyhow::Result<()> + Send + Sync>;

/// `/api/budget` cache: (fetched at, device session id, MeResponse JSON).
pub type BudgetCache = Arc<Mutex<Option<(Instant, Option<String>, serde_json::Value)>>>;

/// `ETag` cache of asset files: path -> (size, mtime, sha256 hex).
pub type EtagCache = Arc<std::sync::Mutex<HashMap<PathBuf, (u64, SystemTime, String)>>>;

#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<RwLock<Config>>,
    pub dir: PathBuf,
    pub store: Arc<Store>,
    pub auth: Arc<SessionManager>,
    pub runner: Arc<Runner>,
    pub assets: Arc<AssetStore>,
    pub catalog: Arc<CatalogCache>,
    pub shutdown: CancellationToken,
    pub accepting: Arc<AtomicBool>,
    /// Gateway client (quote / budget / catalog proxies).
    pub api: Arc<dyn ServerApi>,
    /// Push channel: the runner publishes `JobChanged`, handlers `SessionChanged`, serve `AuthChanged`.
    pub events: broadcast::Sender<WsMessage>,
    pub net: NetInfo,
    /// Serialises send creation against session deletion and `shutdown/idle` (atomic busy checks).
    pub gate: Arc<Mutex<()>>,
    pub budget: BudgetCache,
    pub etags: EtagCache,
    /// None in tests: the server URL of `api` is fixed.
    pub retarget: Option<Retarget>,
    /// fal.ai jobs (own fal key, independent of the ArgoLink sign-in).
    pub fal: crate::fal::FalJobs,
}

impl AppState {
    /// Opens the store, the session (takes `session.lock`), the asset store and the catalog cache in
    /// `dir`, and creates the runner (not started). `listening` is the address the daemon serves on.
    pub fn build(cfg: Config, dir: PathBuf, api: Arc<dyn ServerApi>, listening: SocketAddr) -> anyhow::Result<AppState> {
        let store = Arc::new(Store::open(&dir.join(DB_FILE))?);
        let auth = Arc::new(SessionManager::load(&dir, api.clone())?);
        let assets = Arc::new(AssetStore::new(dir.join("assets")));
        let catalog = Arc::new(CatalogCache::new(dir.join(CATALOG_FILE)));
        let (events, _) = broadcast::channel(EVENTS_CAPACITY);
        let runner = Arc::new(Runner::with_options(
            store.clone(),
            auth.clone(),
            api.clone(),
            assets.clone(),
            catalog.clone(),
            events.clone(),
            RunnerOptions { machine_id: Some(cfg.machine_id.clone()), ..Default::default() },
        ));
        let net = NetInfo { listening, allow_remote: cfg.allow_remote };
        let fal = crate::fal::FalJobs::new(&dir);
        Ok(AppState {
            cfg: Arc::new(RwLock::new(cfg)),
            dir,
            store,
            auth,
            runner,
            assets,
            catalog,
            shutdown: CancellationToken::new(),
            accepting: Arc::new(AtomicBool::new(true)),
            api,
            events,
            net,
            gate: Arc::new(Mutex::new(())),
            budget: Arc::default(),
            etags: Arc::default(),
            retarget: None,
            fal,
        })
    }

    /// Best-effort push (no subscribers is fine).
    pub fn notify(&self, msg: WsMessage) {
        let _ = self.events.send(msg);
    }

    /// Revalidates the catalog cache when signed in (errors are logged only).
    pub async fn refresh_catalog(&self) {
        if !self.auth.status().await.signed_in {
            return;
        }
        let api = self.api.clone();
        let catalog = self.catalog.clone();
        let res = self
            .auth
            .with_token(|at| {
                let api = api.clone();
                let catalog = catalog.clone();
                async move { catalog.refresh(api.as_ref(), &at).await }
            })
            .await;
        if let Err(e) = res {
            tracing::warn!("catalog refresh failed: {e}");
        }
    }
}

/// Host name reported by /health.
pub fn hostname() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "argolink-host".to_string())
}

/// Server URL to start with: config.json, else the one stored with the device session.
fn initial_server_url(cfg: &Config, dir: &Path) -> String {
    if let Some(u) = cfg.server_url.as_deref().filter(|u| !u.is_empty()) {
        return u.to_string();
    }
    std::fs::read(dir.join(crate::auth::SESSION_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("serverUrl").and_then(|s| s.as_str()).map(str::to_string))
        .unwrap_or_else(|| PLACEHOLDER_SERVER.to_string())
}

/// daemon.log (truncated above 5 MB) as the tracing sink; a subscriber installed by the caller wins.
fn init_logging(dir: &Path) {
    let path = dir.join(LOG_FILE);
    let truncate = std::fs::metadata(&path).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false);
    let file = std::fs::OpenOptions::new()
        .create(true)
        .append(!truncate)
        .write(true)
        .truncate(truncate)
        .open(&path);
    let Ok(file) = file else { return };
    let filter = tracing_subscriber::EnvFilter::try_from_env("ARGOLINK_LOG")
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_ansi(false)
        .with_writer(std::sync::Mutex::new(file))
        .try_init();
}

/// Single instance -> `CliError::AlreadyRunning` wrapped in anyhow (the caller downcasts it to exit 3):
/// the session lock is held by another process, or the port is taken.
fn already_running(msg: String) -> anyhow::Error {
    eprintln!("argolink serve: {msg}");
    tracing::error!("{msg}");
    anyhow::Error::new(CliError::AlreadyRunning)
}

/// Runs the daemon until `/api/shutdown`, `/api/shutdown/idle` or Ctrl+C.
///
/// Single instance: `session.lock` taken by another process or the port in use ->
/// `Err(CliError::AlreadyRunning)` (downcast it; exit code 3).
pub async fn serve(cfg: Config, dir: PathBuf) -> anyhow::Result<()> {
    std::fs::create_dir_all(&dir).with_context(|| format!("не удалось создать {}", dir.display()))?;
    init_logging(&dir);

    let switch = Arc::new(switch::SwitchApi::new(&initial_server_url(&cfg, &dir), format!("daemon/{}", crate::VERSION))?);
    let api: Arc<dyn ServerApi> = switch.clone();

    // The session lock first: another daemon on another port must also be detected. The probe lock
    // is released at once; `SessionManager::load` takes it for the daemon's lifetime below.
    match crate::auth::SessionLock::try_acquire(&dir) {
        Ok(probe) => drop(probe),
        Err(e) => return Err(already_running(format!("{e:#}"))),
    }
    let addr = cfg.listen_addr();
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            return Err(already_running(format!("адрес {addr} уже занят (демон уже запущен?)")));
        }
        Err(e) => return Err(e).with_context(|| format!("не удалось занять {addr}")),
    };
    let listening = listener.local_addr().unwrap_or(addr);

    let mut state = AppState::build(cfg, dir.clone(), api, listening).map_err(|e| {
        // Lost the race for session.lock between the probe and the load.
        if format!("{e:#}").contains(crate::auth::LOCK_FILE) { already_running(format!("{e:#}")) } else { e }
    })?;
    let sw = switch.clone();
    state.retarget = Some(Arc::new(move |url: &str| sw.set(url)));

    let pid_path = dir.join(PID_FILE);
    if let Err(e) = std::fs::write(&pid_path, std::process::id().to_string()) {
        tracing::warn!("cannot write {}: {e}", pid_path.display());
    }
    tracing::info!("argolink daemon {} listening on {listening} (pid {})", crate::VERSION, std::process::id());
    println!("argolink serve: слушаю {listening}");

    let runner_task = state.runner.clone().start();
    spawn_auth_forwarder(&state);
    spawn_catalog_refresher(&state);
    {
        let token = state.shutdown.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => token.cancel(),
                _ = token.cancelled() => {}
            }
        });
    }

    let app = router(state.clone());
    let token = state.shutdown.clone();
    let server = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(token.clone().cancelled_owned());
    let result = tokio::select! {
        r = server => r.context("ошибка HTTP-сервера"),
        _ = async { token.cancelled().await; tokio::time::sleep(SHUTDOWN_GRACE).await } => {
            tracing::warn!("in-flight requests did not finish in time");
            Ok(())
        }
    };

    tracing::info!("shutting down");
    state.accepting.store(false, Ordering::SeqCst);
    state.shutdown.cancel();
    state.runner.stop().await;
    let _ = tokio::time::timeout(Duration::from_secs(3), runner_task).await;
    let _ = std::fs::remove_file(&pid_path);
    result
}

/// AuthStatus broadcasts -> `auth.changed` pushes; a fresh sign-in revalidates the catalog.
fn spawn_auth_forwarder(state: &AppState) {
    let st = state.clone();
    let mut rx = st.auth.subscribe();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = st.shutdown.cancelled() => break,
                msg = rx.recv() => match msg {
                    Ok(status) => {
                        let signed_in = status.signed_in;
                        *st.budget.lock().await = None;
                        st.notify(WsMessage::AuthChanged { status });
                        if signed_in {
                            let st2 = st.clone();
                            tokio::spawn(async move { st2.refresh_catalog().await });
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            }
        }
    });
}

fn spawn_catalog_refresher(state: &AppState) {
    let st = state.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(CATALOG_REFRESH);
        loop {
            tokio::select! {
                _ = st.shutdown.cancelled() => break,
                _ = tick.tick() => st.refresh_catalog().await,
            }
        }
    });
}

/// Full router: http routes + optional /ws + middleware (guard, body limit, 404 envelope).
/// Serve it with `into_make_service_with_connect_info::<SocketAddr>()`: without the peer address
/// every "local" route answers 403.
pub fn router(state: AppState) -> axum::Router {
    axum::Router::new()
        .merge(http::routes())
        .merge(fal::routes())
        .merge(ws::routes())
        .fallback(http::not_found)
        .layer(axum::extract::DefaultBodyLimit::max(http::JSON_BODY_LIMIT))
        .layer(axum::middleware::from_fn_with_state(state.clone(), http::guard))
        .with_state(state)
}
