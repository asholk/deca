use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::{Body, to_bytes},
    extract::{
        Path, Query, Request, State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use reqwest::Url;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::time::timeout;
use tokio_tungstenite::{
    connect_async, tungstenite as wire, tungstenite::client::IntoClientRequest,
};

use crate::daemon::{Credentials, DEVICE, Daemon, Failure, Launch, TERM_PROTOCOL};
use crate::lifecycle::Lifecycle;

mod clickup;
#[cfg(windows)]
pub(crate) mod html;
pub(crate) mod orbit;
mod plugins;
mod telegram_folder;
mod unreal;
mod voice;

#[derive(Clone)]
pub struct Access {
    origin: String,
    hosts: Vec<String>,
    phone: bool,
}

impl Access {
    pub fn owner(port: u16) -> Self {
        Self {
            origin: format!("http://127.0.0.1:{port}"),
            hosts: vec![format!("127.0.0.1:{port}"), format!("localhost:{port}")],
            phone: false,
        }
    }

    pub fn phone(origin: &str) -> Result<Self, Box<dyn std::error::Error>> {
        let url = Url::parse(origin)?;
        if url.scheme() != "https"
            || url.host().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(
                "CAPROCK_RUST_PHONE_ORIGIN must be the HTTPS origin of a chosen proxy".into(),
            );
        }
        let origin = url.origin().ascii_serialization();
        let authority = origin.trim_start_matches("https://").to_owned();
        Ok(Self {
            origin,
            hosts: vec![authority],
            phone: true,
        })
    }

    pub fn is_phone(&self) -> bool {
        self.phone
    }

    pub fn public_origin(&self) -> &str {
        &self.origin
    }

    fn allows_origin(&self, headers: &HeaderMap, value: &HeaderValue) -> bool {
        if self.phone {
            return value == self.origin.as_str();
        }
        let host = headers
            .get(header::HOST)
            .and_then(|host| host.to_str().ok());
        host.is_some_and(|host| value == format!("http://{host}").as_str())
    }

    fn credentials<'a>(&self, token: Option<&'a HeaderValue>) -> Credentials<'a> {
        if self.phone {
            Credentials::Paired(token)
        } else {
            Credentials::Owner
        }
    }
}

#[derive(Clone)]
struct App {
    daemon: Daemon,
    access: Access,
    lifecycle: Arc<Lifecycle>,
}

pub fn app(daemon: Daemon, access: Access) -> Router {
    let state = App {
        daemon,
        access,
        lifecycle: Arc::default(),
    };
    let router = Router::new();
    #[cfg(windows)]
    let router = router.route("/html-preview/{key}", get(html::serve));
    router
        .route("/", get(index))
        .route("/assets/{name}", get(asset))
        .route("/api/plugins", get(plugins::status).post(plugins::install))
        .route("/plugins/voice/{name}", get(voice::plugin))
        .route(
            "/api/voice/{session}/{note}",
            axum::routing::post(voice::send),
        )
        .route("/voice/{note}", get(voice::play))
        .route("/preview/{session}", get(preview))
        .route("/api/orbit-telegram", get(orbit::personal_telegram).post(orbit::personal_telegram))
        .route("/api/telegram-tree", axum::routing::post(orbit::telegram_tree))
        .route("/api/orbit-studio", get(orbit::studio).post(orbit::studio_login))
        .route("/api/orbit-media", get(orbit::status).post(orbit::change))
        .route("/api/unreal", get(unreal::status))
        .route("/api/clickup", get(clickup::notifications))
        .route("/api/clickup/destination", get(clickup::destination).post(clickup::destination))
        .route("/api/clickup/reply", axum::routing::post(clickup::reply))
        .route("/api/{action}", any(local))
        .route("/api/machines/{id}", any(machine))
        .route("/api/target/{machine}/{*operation}", any(target))
        .route("/socket/{machine}/{session}", get(terminal))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            browser_boundary,
        ))
        .with_state(state)
}

async fn browser_boundary(State(app): State<App>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    let origin = headers.get(header::ORIGIN);
    let preview = request.uri().path().starts_with("/html-preview/");
    let recognizer = request.uri().path() == "/assets/voice-worker.js";
    let socket = request.uri().path().starts_with("/socket/");
    let api = request.uri().path().starts_with("/api/");
    let forwarded = !app.access.phone
        && headers.keys().any(|name| {
            let name = name.as_str();
            matches!(name, "forwarded" | "via" | "x-real-ip" | "true-client-ip")
                || ["x-forwarded-", "cf-", "tailscale-", "ngrok-", "x-ngrok-"]
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
        });
    if !host.is_some_and(|host| app.access.hosts.iter().any(|expected| expected == host))
        || forwarded
        || origin.is_some_and(|value| !app.access.allows_origin(headers, value))
        || (socket && origin.is_none())
        || (api && headers.get("x-caprock-rust") != Some(&HeaderValue::from_static("1")))
        || ((api || socket)
            && headers
                .get("sec-fetch-site")
                .is_some_and(|site| matches!(site.as_bytes(), b"cross-site" | b"same-site")))
    {
        return Failure::new(
            StatusCode::FORBIDDEN,
            "This request came from another origin.",
        )
        .into_response();
    }
    let mut response = next.run(request).await;
    let preview = preview && response.status().is_success();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    if preview {
        headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
            "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
        ));
        return response;
    }
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    // xterm sets element styles dynamically. Scripts and network access stay same-origin.
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            if recognizer { "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'" } else {
            "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self' data: blob:; font-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" },
        ),
    );
    response
}

async fn index() -> Response {
    static_asset(
        "text/html; charset=utf-8",
        include_bytes!("../web/index.html"),
    )
}

#[derive(Deserialize)]
struct Preview {
    path: String,
}

// Same-origin media elements only. The daemon owns workspace confinement,
// symlink checks, format validation and range handling.
async fn preview(
    State(app): State<App>,
    Path(session): Path<String>,
    Query(query): Query<Preview>,
    headers: HeaderMap,
) -> Result<Response, Failure> {
    let dest = headers.get("sec-fetch-dest").and_then(|v| v.to_str().ok());
    if app.access.phone
        || headers.get("sec-fetch-site") != Some(&HeaderValue::from_static("same-origin"))
        || !matches!(dest, Some("image" | "video" | "audio"))
        || query.path.len() > 4096
        || query.path.contains("://")
        || query.path.starts_with(['/', '\\']) && query.path[1..].starts_with(['/', '\\'])
    {
        return Err(not_found());
    }
    let source = app
        .daemon
        .artifact(
            identifier(&session)?,
            &query.path,
            headers.get(header::RANGE),
        )
        .await?;
    let mime = source
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok());
    if !source.status().is_success()
        || !mime.is_some_and(|kind| kind.split_once('/').map(|pair| pair.0) == dest)
    {
        return Err(not_found());
    }
    let mut result = Response::builder().status(source.status());
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::ACCEPT_RANGES,
        header::CONTENT_RANGE,
    ] {
        if let Some(value) = source.headers().get(&name) {
            result = result.header(name, value);
        }
    }
    let stream = futures_util::stream::try_unfold(source, |mut response| async move {
        response
            .chunk()
            .await
            .map(|chunk| chunk.map(|data| (data, response)))
    });
    result
        .body(Body::from_stream(stream))
        .map_err(|_| not_found())
}

async fn asset(Path(name): Path<String>) -> Response {
    let (kind, bytes): (&str, &[u8]) = match name.as_str() {
        "deca-icon.png" => ("image/png", include_bytes!("../assets/deca-icon.png")),
        "codex-spritesheet-v4.webp" => (
            "image/webp",
            include_bytes!("../web/codex-spritesheet-v4.webp"),
        ),
        "voice.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/voice.js"),
        ),
        "voice-worker.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/voice/worker.js"),
        ),
        "voice-capture.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/voice/capture.js"),
        ),
        "plugins.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/plugins.js"),
        ),
        "hotkeys.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/hotkeys.js"),
        ),
        "updates.txt" => (
            "text/plain; charset=utf-8",
            include_bytes!(concat!(env!("OUT_DIR"), "/updates.txt")),
        ),
        "clickup.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/clickup.js"),
        ),
        "workspace.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/workspace.js"),
        ),
        "i18n.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/i18n.js"),
        ),
        "workspace-settings.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/workspace-settings.js"),
        ),
        "chat-deck.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/chat-deck.js"),
        ),
        "highlight.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/highlight.js"),
        ),
        "operation-media.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/operation-media.js"),
        ),
        "prose.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/prose.js"),
        ),
        "qr.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/qr.js"),
        ),
        "terminal.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/terminal.js"),
        ),
        "plugins.css" => (
            "text/css; charset=utf-8",
            include_bytes!("../web/plugins.css"),
        ),
        "workspace.css" => (
            "text/css; charset=utf-8",
            include_bytes!("../web/workspace.css"),
        ),
        "roboto-cyrillic-ext-wght-normal.woff2" => (
            "font/woff2",
            include_bytes!("../web/vendor/roboto-cyrillic-ext-wght-normal.woff2"),
        ),
        "roboto-cyrillic-wght-normal.woff2" => (
            "font/woff2",
            include_bytes!("../web/vendor/roboto-cyrillic-wght-normal.woff2"),
        ),
        "roboto-latin-ext-wght-normal.woff2" => (
            "font/woff2",
            include_bytes!("../web/vendor/roboto-latin-ext-wght-normal.woff2"),
        ),
        "roboto-latin-wght-normal.woff2" => (
            "font/woff2",
            include_bytes!("../web/vendor/roboto-latin-wght-normal.woff2"),
        ),
        "roboto-OFL.txt" => (
            "text/plain; charset=utf-8",
            include_bytes!("../web/vendor/roboto-OFL.txt"),
        ),
        "xterm.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/vendor/xterm.js"),
        ),
        "xterm.css" => (
            "text/css; charset=utf-8",
            include_bytes!("../web/vendor/xterm.css"),
        ),
        "addon-fit.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("../web/vendor/addon-fit.js"),
        ),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    static_asset(kind, bytes)
}

fn static_asset(kind: &'static str, bytes: &'static [u8]) -> Response {
    ([(header::CONTENT_TYPE, kind)], Body::from(bytes)).into_response()
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1, "code": self.2 }))).into_response()
    }
}

type Reply = Result<Json<Value>, Failure>;

async fn local(State(app): State<App>, Path(action): Path<String>, request: Request) -> Reply {
    let http = request.method().clone();
    let token = request.headers().get(DEVICE).cloned();
    let daemon = &app.daemon;
    let credentials = app.access.credentials(token.as_ref());
    let value = match (http, action.as_str()) {
        (Method::GET, "connection") => {
            if !app.access.phone {
                app.lifecycle.start(daemon).await?;
            }
            let me = daemon
                .call(Method::GET, "/v1/pair/me", &[], None, credentials)
                .await;
            match me {
                Ok(me) if app.access.phone => {
                    json!({ "mode": "phone", "role": me["role"], "name": me["name"] })
                }
                Ok(_) => json!({ "mode": "desktop", "role": "owner" }),
                Err(Failure(StatusCode::UNAUTHORIZED, _, _)) if app.access.phone => {
                    json!({ "mode": "phone", "role": "unpaired" })
                }
                Err(failure) => return Err(failure),
            }
        }
        (Method::POST, "pair") if app.access.phone => {
            let pair: Pair = body(request).await?;
            if pair.code.trim().is_empty() {
                return Err(Failure::bad("Enter the phone pairing code from DECA."));
            }
            daemon
                .call(
                    Method::POST,
                    "/v1/pair",
                    &[],
                    Some(&json!(pair)),
                    Credentials::Paired(None),
                )
                .await?
        }
        (Method::GET, "machines") if !app.access.phone => {
            daemon
                .call(Method::GET, "/v1/machines", &[], None, credentials)
                .await?
        }
        (Method::GET, "check-machines") if !app.access.phone => {
            daemon
                .call(
                    Method::GET,
                    "/v1/machines",
                    &[("check", "1")],
                    None,
                    credentials,
                )
                .await?
        }
        (Method::GET, "overview") => overview(&app, credentials).await?,
        (Method::POST, "telegram-folder") if !app.access.phone => {
            telegram_folder::prepare(daemon, request).await?
        }
        (method, action) if !app.access.phone && connection_setting(&method, action).is_some() => {
            let path = connection_setting(&method, action).expect("allowed connection setting");
            let payload = if matches!(method, Method::PUT | Method::POST) {
                Some(body::<Value>(request).await?)
            } else if method == Method::DELETE {
                Some(json!({}))
            } else {
                None
            };
            daemon
                .call(method, path, &[], payload.as_ref(), credentials)
                .await?
        }
        #[cfg(windows)]
        (Method::GET, "desktop-startup") if !app.access.phone => crate::startup::desktop(None)?,
        #[cfg(windows)]
        (Method::PUT, "desktop-startup") if !app.access.phone => {
            let change: AutostartChange = body(request).await?;
            crate::startup::desktop(Some(change.enabled))?
        }
        (Method::GET, "autostart") if !app.access.phone => {
            json!(app.lifecycle.autostart(daemon, None).await?)
        }
        (Method::PUT, "autostart") if !app.access.phone => {
            let change: AutostartChange = body(request).await?;
            json!(
                app.lifecycle
                    .autostart(daemon, Some(change.enabled))
                    .await?
            )
        }
        (Method::POST, "machines") if !app.access.phone => {
            let add: MachineLink = body(request).await?;
            daemon
                .call(
                    Method::POST,
                    "/v1/machines",
                    &[],
                    Some(&json!(add)),
                    credentials,
                )
                .await?
        }
        (Method::GET, "settings") => {
            let value = daemon
                .call(Method::GET, "/v1/settings", &[], None, credentials)
                .await?;
            settings(&value)
        }
        (Method::PUT, "settings") if !app.access.phone => {
            let patch: Settings = body(request).await?;
            let value = daemon
                .call(
                    Method::PUT,
                    "/v1/settings",
                    &[],
                    Some(&json!(patch)),
                    credentials,
                )
                .await?;
            settings(&value)
        }
        _ => return Err(not_found()),
    };
    Ok(Json(value))
}

fn connection_setting(method: &Method, action: &str) -> Option<&'static str> {
    match (method, action) {
        (&Method::GET, "phone-status") => Some("/v1/pair/state"),
        (&Method::POST | &Method::DELETE, "phone-code") => Some("/v1/pair/code"),
        (&Method::POST, "phone-network") => Some("/v1/pair/lan"),
        (&Method::POST, "phone-remote") => Some("/v1/pair/remote"),
        (&Method::GET, "telegram-status") => Some("/v1/telegram"),
        (&Method::GET, "telegram-holders") => Some("/v1/telegram/holders"),
        (&Method::PUT, "telegram-token") => Some("/v1/telegram/token"),
        (&Method::PUT, "telegram-holder") => Some("/v1/telegram/via"),
        (&Method::POST | &Method::DELETE, "telegram-pair") => Some("/v1/telegram/pair"),
        _ => None,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AutostartChange {
    enabled: bool,
}

async fn overview(app: &App, credentials: Credentials<'_>) -> Result<Value, Failure> {
    let daemon = &app.daemon;
    let active = [("active", "true")];
    let all = [("active", "true"), ("machines", "all")];
    let read = |query| daemon.call(Method::GET, "/v1/sessions", query, None, credentials);
    let (answer, linked) = if app.access.phone {
        (read(&active).await?, false)
    } else {
        match read(&all).await {
            Ok(answer) => (answer, true),
            Err(Failure(StatusCode::NOT_IMPLEMENTED, _, _)) => (read(&active).await?, false),
            Err(error) => return Err(error),
        }
    };
    let (rows, machines) = if linked {
        (
            &answer["sessions"],
            answer["machines"].as_array().cloned().unwrap_or_default(),
        )
    } else {
        (&answer, Vec::new())
    };
    let rows = rows.as_array().ok_or_else(|| {
        Failure::new(
            StatusCode::BAD_GATEWAY,
            "Caprock did not return a session list.",
        )
    })?;
    let open = |row: &&Value| {
        matches!(row["status"].as_str(), Some("active" | "idle")) && row["detached"] != true
    };
    let total = rows.iter().filter(open).count();
    let working = rows
        .iter()
        .filter(open)
        .filter(|row| row["activity"]["health"] == "working")
        .count();
    // The upstream default page has 200 rows per computer. With no explicit
    // limit the across-computers response keeps each computer's whole page.
    let partial = rows.iter().filter(|row| row["machine"].is_null()).count() >= 200
        || machines
            .iter()
            .any(|pc| pc["status"] != "online" || pc["count"].as_u64().unwrap_or(0) >= 200);
    Ok(json!({ "working": working, "total": total, "partial": partial, "machines": machines }))
}

async fn machine(State(app): State<App>, Path(id): Path<String>, request: Request) -> Reply {
    if app.access.phone {
        return Err(not_found());
    }
    let path = format!("/v1/machines/{}", identifier(&id)?);
    let method = request.method().clone();
    let payload = match method {
        Method::PATCH => json!(body::<Name>(request).await?),
        Method::DELETE => json!({}),
        _ => return Err(not_found()),
    };
    Ok(Json(
        app.daemon
            .call(method, &path, &[], Some(&payload), Credentials::Owner)
            .await?,
    ))
}

#[derive(Default, Deserialize)]
struct TargetQuery {
    active: Option<bool>,
    history: Option<bool>,
    dir: Option<String>,
    before: Option<u64>,
    event: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddSignIn {
    agent: String,
    label: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreferSignIn {
    agent: String,
}

fn sign_in_agent(agent: &str) -> Result<&str, Failure> {
    match agent {
        "codex" | "claude" => Ok(agent),
        _ => Err(Failure::bad("Unsupported subscription agent.")),
    }
}

// Only mark a session already visible on this computer. Do not pass pairing
// data, request bodies or Telegram identifiers to the webview.
fn local_alfred(raw: &[u8]) -> Option<String> {
    #[derive(Deserialize)]
    struct Link {
        session: String,
        machine: String,
    }
    #[derive(Deserialize)]
    struct Turn {
        session: String,
        requested: i64,
        #[serde(default)]
        accepted: bool,
        #[serde(default)]
        parent_request: String,
    }
    #[derive(Deserialize)]
    struct Routes {
        alfred_session: Option<Link>,
        #[serde(default)]
        alfred_turns: std::collections::HashMap<String, Turn>,
    }
    let routes: Routes = serde_json::from_slice(raw).ok()?;
    if let Some(link) = routes.alfred_session {
        return (link.machine == "local" && !link.session.is_empty()).then_some(link.session);
    }
    routes
        .alfred_turns
        .into_values()
        .filter(|t| t.accepted && t.parent_request.is_empty() && !t.session.is_empty())
        .max_by_key(|t| t.requested)
        .map(|t| t.session)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileAction {
    path: String,
    mode: String,
}

fn visual_file(path: &std::path::Path) -> bool {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "svg"
            | "bmp"
            | "ico"
            | "mp4"
            | "mov"
            | "m4v"
            | "webm"
    )
}

fn session_file(root: &str, path: &str) -> Option<std::path::PathBuf> {
    use std::path::Path;
    let root = Path::new(root);
    if !root.is_absolute() {
        return None;
    }
    let file = root.join(path).canonicalize().ok()?;
    let root = root.canonicalize().ok()?;
    (file.starts_with(root) && file.is_file()).then_some(file)
}

fn gallery_text_path(path: &str) -> bool {
    if path.len() > 4096 || path.contains([':', '\u{0}']) || path.starts_with(['/', '\\']) {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    if lower.split(['/', '\\']).any(|part| {
        part.is_empty() || part.starts_with('.') || part.contains("credential")
            || part.contains("secret") || part == "auth.json" || part == "token.json"
    }) {
        return false;
    }
    matches!(lower.rsplit_once('.').map(|(_, ext)| ext),
        Some("txt" | "md" | "markdown" | "rst" | "log" | "csv" | "tsv" | "json" | "jsonl"
            | "xml" | "yaml" | "yml" | "toml" | "ini" | "html" | "htm" | "css" | "js"
            | "jsx" | "ts" | "tsx" | "cjs" | "mjs" | "cts" | "mts" | "py" | "go" | "rs"
            | "sh" | "ps1" | "c" | "cpp" | "h" | "java" | "sql"))
}

fn gallery_excerpt(root: &str, path: &str) -> Option<String> {
    use std::io::Read;
    if !gallery_text_path(path) {
        return None;
    }
    let file = session_file(root, path)?;
    let base = std::path::Path::new(root).canonicalize().ok()?;
    let relative = file.strip_prefix(base).ok()?.to_str()?;
    if !gallery_text_path(relative) {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(file).ok()?.take(2048).read_to_end(&mut bytes).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    let text = match std::str::from_utf8(&bytes) {
        Ok(text) => text,
        Err(e) if e.error_len().is_none() && bytes.len() == 2048 =>
            std::str::from_utf8(&bytes[..e.valid_up_to()]).ok()?,
        Err(_) => return None,
    };
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() || text.contains("PRIVATE KEY-----") {
        return None;
    }
    Some(text.chars().take(360).collect())
}

fn document_file(path: &std::path::Path) -> bool {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or_default();
    matches!(ext.to_ascii_lowercase().as_str(),
        "pdf" | "md" | "markdown" | "txt" | "csv" | "tsv" | "json" | "log"
        | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp"
        | "rtf" | "mp3" | "wav" | "m4a" | "flac" | "ogg" | "zip" | "7z" | "rar")
}

#[cfg(windows)]
fn shell_file(path: &std::path::Path) -> Option<&str> {
    let name = path.to_str()?.strip_prefix(r"\\?\")?;
    std::path::Path::new(name).is_absolute().then_some(name)
}

#[cfg(windows)]
fn open_document(file: &std::path::Path) -> Result<(), Failure> {
    use std::ptr::null;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let name = shell_file(file).ok_or_else(not_found)?;
    let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let result = unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|_| Failure::bad("Could not initialize the Windows shell"))?;
        let opened = ShellExecuteW(std::ptr::null_mut(), null(), wide.as_ptr(), null(), null(), SW_SHOWNORMAL);
        CoUninitialize();
        opened as usize
    };
    if result <= 32 {
        return Err(Failure::bad(format!("Windows could not open this file (code {result})")));
    }
    Ok(())
}

#[cfg(not(windows))]
fn open_document(_: &std::path::Path) -> Result<(), Failure> {
    Err(Failure::bad("Open this file on the Windows desktop"))
}

#[cfg(windows)]
fn copy_file(file: &std::path::Path) -> bool {
    use std::{os::windows::process::CommandExt, path::Path, process::Command};
    let Some(windows) = std::env::var_os("SystemRoot") else {
        return false;
    };
    let Some(name) = shell_file(file) else {
        return false;
    };
    // Pass the path as data only. FileDropList puts CF_HDROP on the clipboard.
    Command::new(Path::new(&windows).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command",
            "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Windows.Forms; $files=[Collections.Specialized.StringCollection]::new(); [void]$files.Add($env:DECA_COPY_FILE); [Windows.Forms.Clipboard]::SetFileDropList($files)"])
        .env("DECA_COPY_FILE", name)
        .creation_flags(0x08000000)
        .status().is_ok_and(|s| s.success())
}

#[cfg(not(windows))]
fn copy_file(_: &std::path::Path) -> bool {
    false
}

// Build a continuation from a fresh daemon record only. The caller supplies
// no path, prompt, command, subscription or agent-native thread identifier.
fn codex_continuation(id: &str, source: &Value) -> Result<Value, Failure> {
    if source["session_id"] != id
        || source["agent"] != "codex"
        || source["status"] != "ended"
        || source["resume"]["ok"] != true
        || source["cwd"].as_str().is_none_or(|cwd| cwd.trim().is_empty())
    {
        return Err(Failure::bad("This Codex session is not available to continue."));
    }
    let mut data = json!({
        "agent":"codex", "cwd":source["cwd"], "resume":id, "fork":false,
        "permission_mode":"default"
    });
    for field in ["model", "effort"] {
        if let Some(value) = source[field].as_str().filter(|s| !s.is_empty()) {
            data[field] = json!(value);
        }
    }
    Ok(data)
}

async fn target(
    State(app): State<App>,
    Path((machine, operation)): Path<(String, String)>,
    Query(args): Query<TargetQuery>,
    request: Request,
) -> Reply {
    let token = request.headers().get(DEVICE).cloned();
    let credentials = app.access.credentials(token.as_ref());
    let method = request.method().clone();
    let mut payload = None;
    let mut query = Vec::new();
    let before = args.before.map(|id| id.to_string());
    let segments: Vec<_> = operation.split('/').collect();
    let sign_ins = segments.first() == Some(&"sign-ins");
    if sign_ins && (app.access.phone || machine != "local") {
        return Err(Failure::new(
            StatusCode::FORBIDDEN,
            "Manage subscriptions on the local computer.",
        ));
    }
    let path = match (&method, segments.as_slice()) {
        (&Method::POST, ["paste-image"]) if !app.access.phone && machine == "local" => {
            let image: PastedImage = sized_body(request, 14 << 20).await?;
            payload = Some(image.payload()?);
            "/v1/paste".into()
        }
        (&Method::GET, ["catalog"]) => "/v1/agents/catalog".into(),
        (&Method::GET, ["subscriptions" | "sign-ins"]) => "/v1/subscriptions".into(),
        (&Method::POST, ["sign-ins"]) => {
            let add: AddSignIn = body(request).await?;
            if add.label.trim().is_empty() {
                return Err(Failure::bad("Enter a subscription name."));
            }
            payload = Some(json!({"agent":sign_in_agent(&add.agent)?, "label":add.label.trim()}));
            "/v1/subscriptions".into()
        }
        (&Method::PATCH, ["sign-ins", id]) if crate::daemon::sign_in_id(id) => {
            let choice: PreferSignIn = body(request).await?;
            payload = Some(json!({"agent":sign_in_agent(&choice.agent)?, "make_default":true}));
            format!("/v1/subscriptions/{id}")
        }
        (&Method::GET, ["settings"]) => "/v1/settings".into(),
        (&Method::GET, ["projects"]) => "/v1/projects".into(),
        (&Method::GET | &Method::POST, ["project-teams"]) if !app.access.phone => {
            if method == Method::POST {
                payload = Some(json!(body::<ProjectTeam>(request).await?));
            }
            "/v1/project-teams".into()
        }
        (&Method::GET | &Method::POST, ["nexus"]) if !app.access.phone => {
            if method == Method::POST {
                payload = Some(json!(body::<NexusBinding>(request).await?));
            }
            "/v1/telegram/nexus".into()
        }
        (&Method::POST, ["nexus", "unlink"]) if !app.access.phone && machine == "local" => {
            let unlink = body::<NexusUnlink>(request).await?;
            if !unlink.chat.parse::<i64>().is_ok_and(|id| id < 0)
                || unlink.thread == 0 || unlink.session.is_empty() || unlink.binding.is_empty()
            {
                return Err(Failure::bad("Refresh the linked topic before disconnecting."));
            }
            payload = Some(json!(unlink));
            "/v1/telegram/nexus/unlink".into()
        }
        (&Method::POST, ["nexus", "message"]) if !app.access.phone => {
            let message: NexusMessage = body(request).await?;
            identifier(&message.session)?;
            payload = Some(json!(message));
            "/v1/telegram/nexus/message".into()
        }
        (&Method::GET, ["projects", id, "worktrees"]) => {
            format!("/v1/projects/{}/worktrees", identifier(id)?)
        }
        (&Method::GET, ["browse"]) => {
            if let Some(dir) = args.dir.as_deref() {
                query.push(("dir", dir));
            }
            "/v1/browse".into()
        }
        (&Method::POST, ["projects"]) => {
            payload = Some(json!(body::<ProjectFolder>(request).await?));
            "/v1/projects".into()
        }
        (&Method::PATCH, ["projects", id]) => {
            payload = Some(json!(body::<ProjectPatch>(request).await?));
            format!("/v1/projects/{}", identifier(id)?)
        }
        (&Method::DELETE, ["projects", id]) => {
            payload = Some(json!({}));
            format!("/v1/projects/{}", identifier(id)?)
        }
        (&Method::GET, ["sessions"]) => {
            if args.active == Some(true) {
                query.extend([("active", "true"), ("limit", "2000")]);
            } else if args.history == Some(true) && !app.access.phone {
                query.push(("limit", "2000"));
            } else {
                query.push(("limit", "80"));
            }
            "/v1/sessions".into()
        }
        (&Method::GET, ["sessions", id]) => format!("/v1/sessions/{}", identifier(id)?),
        (&Method::GET, ["sessions", id, "permission-mode"]) => {
            format!("/v1/sessions/{}/permission-mode", identifier(id)?)
        }
        (&Method::GET, ["sessions", id, "subagents"]) if !app.access.phone => {
            format!("/v1/sessions/{}/subagents", identifier(id)?)
        }
        (&Method::GET, ["sessions", id, "subagents", agent]) if !app.access.phone => {
            format!(
                "/v1/sessions/{}/subagents/{}",
                identifier(id)?,
                identifier(agent)?
            )
        }
        (&Method::GET, ["sessions", id, "subagents", agent, "events"]) if !app.access.phone => {
            let agent = identifier(agent)?;
            let path = target_path(
                &app.access,
                &machine,
                &format!("/v1/sessions/{}/events", identifier(id)?),
            )?;
            query.extend([
                ("limit", "240"),
                ("slim", "1"),
                (
                    "kind",
                    "turn.user,turn.assistant,turn.end,tool.pre,tool.post",
                ),
            ]);
            if let Some(cursor) = before.as_deref() {
                query.push(("before", cursor));
            } else {
                query.push(("newest", "1"));
            }
            let mut rows = app
                .daemon
                .call(Method::GET, &path, &query, None, credentials)
                .await?;
            // Page by the whole session, but only expose the selected worker.
            let rows = rows.as_array_mut().ok_or_else(not_found)?;
            let next = if rows.len() == 240 {
                rows[0]["id"].as_u64()
            } else {
                None
            };
            rows.retain(|row| row["agent_id"].as_str() == Some(agent));
            return Ok(Json(json!({"events": rows, "before": next})));
        }
        (&Method::GET, ["sessions", id, "reply-tail"]) if !app.access.phone => {
            query.extend([
                ("limit", "12"),
                ("main", "1"),
                ("slim", "1"),
                ("kind", "turn.user,turn.assistant,turn.end"),
                ("newest", "1"),
            ]);
            format!("/v1/sessions/{}/events", identifier(id)?)
        }
        (&Method::GET, ["sessions", id, "events"]) => {
            query.extend([
                ("limit", "120"),
                ("main", "1"),
                ("slim", "1"),
                (
                    "kind",
                    "turn.user,turn.assistant,turn.end,tool.pre,tool.post",
                ),
            ]);
            if let Some(before) = before.as_deref() {
                query.push(("before", before));
            } else {
                query.push(("newest", "1"));
            }
            format!("/v1/sessions/{}/events", identifier(id)?)
        }
        (&Method::GET, ["sessions", id, "task-result"])
        | (&Method::GET, ["sessions", id, "subagents", _, "task-result"]) => {
            let worker = if segments.len() == 5 {
                if app.access.phone {
                    return Err(not_found());
                }
                Some(identifier(segments[3])?)
            } else {
                None
            };
            // "before" is chronological. Only "after" uses a row ID cursor,
            // so this also works for the newest result and backfilled calls.
            let expected = args
                .event
                .filter(|id| *id > 0)
                .ok_or_else(|| Failure::bad("Choose a recorded task result."))?;
            let path = target_path(
                &app.access,
                &machine,
                &format!("/v1/sessions/{}/events", identifier(id)?),
            )?;
            let rows = app
                .daemon
                .call(
                    Method::GET,
                    &path,
                    &[("after", &(expected - 1).to_string()), ("limit", "1")],
                    None,
                    credentials,
                )
                .await?;
            let row = &rows[0];
            if row["id"] != expected
                || row["kind"] != "tool.post"
                || row["agent_id"].as_str().filter(|s| !s.is_empty()) != worker
                || (worker.is_none() && row["payload"]["sidechain"] == true)
            {
                return Err(not_found());
            }
            return Ok(Json(json!({"output": row["payload"]["tool_response"]})));
        }
        (&Method::POST, ["sessions", id, "gallery-excerpt"])
            if !app.access.phone && machine == "local" =>
        {
            let session = identifier(id)?;
            let Preview { path } = body(request).await?;
            if !gallery_text_path(&path) {
                return Err(not_found());
            }
            let info = app.daemon.call(
                Method::GET, &format!("/v1/sessions/{session}"), &[], None, credentials,
            ).await?;
            let root = info["cwd"].as_str().ok_or_else(not_found)?.to_owned();
            let text = tokio::task::spawn_blocking(move || gallery_excerpt(&root, &path))
                .await.map_err(|_| not_found())?.ok_or_else(not_found)?;
            return Ok(Json(json!({"text": text})));
        }
        (&Method::POST, ["sessions", id, "artifact-action"])
            if !app.access.phone && machine == "local" =>
        {
            let session = identifier(id)?;
            let FileAction { path, mode } = body(request).await?;
            if !matches!(mode.as_str(), "folder" | "app" | "copy") || path.len() > 4096 {
                return Err(not_found());
            }
            if mode != "folder" {
                let info = app.daemon.call(
                    Method::GET, &format!("/v1/sessions/{session}"), &[], None, credentials,
                ).await?;
                let root = info["cwd"].as_str().ok_or_else(not_found)?.to_owned();
                return tokio::task::spawn_blocking(move || {
                    let file = session_file(&root, &path)
                        .filter(|file| document_file(file) && document_file(std::path::Path::new(&path)))
                        .ok_or_else(not_found)?;
                    if mode == "app" {
                        open_document(&file)?;
                        Ok(Json(json!({"opened": true})))
                    } else if copy_file(&file) {
                        Ok(Json(json!({"copied": true})))
                    } else {
                        Err(Failure::bad("File action failed"))
                    }
                }).await.map_err(|_| Failure::bad("File action failed"))?;
            }
            payload = Some(json!({"path": path, "mode": mode}));
            format!("/v1/sessions/{session}/artifact/open")
        }
        (&Method::POST, ["sessions", id, "media-action"])
            if !app.access.phone && machine == "local" =>
        {
            let session = identifier(id)?;
            let FileAction { path, mode } = body(request).await?;
            if !matches!(mode.as_str(), "copy" | "folder" | "app")
                || path.len() > 4096
                || !visual_file(std::path::Path::new(&path))
                || path.starts_with(['/', '\\'])
                || path.contains("://")
            {
                return Err(not_found());
            }
            // Revalidate the exact file through the same confined preview route.
            let check = app
                .daemon
                .artifact(session, &path, Some(&HeaderValue::from_static("bytes=0-0")))
                .await?;
            if !check.status().is_success() {
                return Err(not_found());
            }
            drop(check);
            if mode == "copy" {
                let info = app
                    .daemon
                    .call(
                        Method::GET,
                        &format!("/v1/sessions/{session}"),
                        &[],
                        None,
                        credentials,
                    )
                    .await?;
                let root = info["cwd"].as_str().ok_or_else(not_found)?.to_owned();
                if !tokio::task::spawn_blocking(move || session_file(&root, &path)
                    .filter(|file| visual_file(file)).is_some_and(|file| copy_file(&file)))
                    .await
                    .unwrap_or(false)
                {
                    return Err(Failure::bad("File action failed"));
                }
                return Ok(Json(json!({"copied": true})));
            }
            payload = Some(json!({"path": path, "mode": mode}));
            format!("/v1/sessions/{session}/artifact/open")
        }
        (&Method::GET, ["sessions", id, "terminal"]) => {
            format!("/v1/agents/{}/term", identifier(id)?)
        }
        (&Method::POST, ["sessions", id, "continue-codex"]) if !app.access.phone && machine == "local" => {
            let source = app.daemon.call(
                Method::GET,
                &format!("/v1/sessions/{}", identifier(id)?),
                &[], None, Credentials::Owner,
            ).await?;
            payload = Some(codex_continuation(id, &source)?);
            "/v1/agents".into()
        }
        (&Method::POST, ["sessions", id, "restore"]) if !app.access.phone && machine == "local" => {
            payload = Some(json!({}));
            format!("/v1/agents/{}/restore", identifier(id)?)
        }
        (&Method::GET, ["sessions", id, "queue"]) => {
            format!("/v1/agents/{}/queue", identifier(id)?)
        }
        (&Method::DELETE, ["sessions", id, "queue", mid])
        | (&Method::POST, ["sessions", id, "queue", mid, "send"]) => {
            let mid = mid
                .parse::<i64>()
                .ok()
                .filter(|n| *n > 0)
                .ok_or_else(|| Failure::bad("Invalid queued message."))?;
            let item = format!("/v1/agents/{}/queue/{mid}", identifier(id)?);
            if method == Method::POST {
                payload = Some(json!({}));
                format!("{item}/send")
            } else {
                item
            }
        }
        (&Method::POST, ["sessions", id, "message"]) => {
            let message: Chat = body(request).await?;
            if message.text.trim().is_empty() {
                return Err(Failure::bad("Type a message first."));
            }
            payload = Some(json!(message));
            format!("/v1/agents/{}/queue", identifier(id)?)
        }
        (&Method::POST, ["launch"]) => {
            payload = Some(body::<Launch>(request).await?.body(app.access.phone)?);
            "/v1/agents".into()
        }
        (&Method::POST, ["bypass-consent"]) if !app.access.phone => {
            let consent: BypassConsent = body(request).await?;
            if !consent.accepted {
                return Err(Failure::bad("Explicit consent is required."));
            }
            payload = Some(json!({}));
            "/v1/claude/bypass-consent".into()
        }
        _ => return Err(not_found()),
    };
    let path = target_path(&app.access, &machine, &path)?;
    let mut result = app
        .daemon
        .call(method, &path, &query, payload.as_ref(), credentials)
        .await?;
    if operation == "sessions"
        && !app.access.phone
        && machine == "local"
        && let Some(dir) = app.daemon.managed_dir()
        && let Some(rows) = result.as_array_mut()
        && let Ok(raw) = tokio::fs::read(dir.join("runtime.json")).await
        && let Ok(runtime) = serde_json::from_slice::<Value>(&raw)
        && let Some(pid) = runtime["pid"].as_u64()
    {
        for kind in ["claude", "codex"] {
            if let Ok(raw) = tokio::fs::read(dir.join(format!("boot-{kind}.json"))).await
                && let Ok(info) = serde_json::from_slice::<Value>(&raw)
                && info["pid"] == pid
                && info["state"] != "ready"
                && let Some(ids) = info["sessions"].as_array()
            {
                for row in rows
                    .iter_mut()
                    .filter(|row| row["agent"] == kind && ids.contains(&row["session_id"]))
                {
                    row["cli_update"] = info["state"].clone();
                }
            }
        }
    }
    if operation == "sessions"
        && !app.access.phone
        && machine == "local"
        && let Some(dir) = app.daemon.managed_dir()
        && let Ok(raw) = tokio::fs::read(dir.join("telegram.json")).await
        && let Some(id) = local_alfred(&raw)
        && let Some(rows) = result.as_array_mut()
        && let Some(row) = rows
            .iter_mut()
            .find(|row| row["session_id"] == id && row["owned"] == true)
    {
        row["alfred_private"] = json!(true);
    }
    // A previous holder may omit group titles. Never expose the cache itself.
    if operation == "nexus"
        && payload.is_none()
        && machine == "local"
        && let Some(dir) = app.daemon.managed_dir()
        && let Ok(raw) = std::fs::read(dir.join("telegram-titles.json"))
        && let Ok(cache) = serde_json::from_slice::<std::collections::HashMap<String, String>>(&raw)
        && let Some(topics) = result["topics"].as_array_mut()
    {
        for topic in topics {
            if topic["chat_title"].as_str().is_none_or(str::is_empty)
                && let Some(title) = topic["chat"].as_str().and_then(|id| cache.get(id))
            {
                topic["chat_title"] = json!(title);
            }
        }
    }
    if operation == "nexus"
        && payload.is_none()
        && machine == "local"
        && let Some(dir) = app.daemon.managed_dir()
        && let Ok(raw) = std::fs::read(dir.join("telegram-avatars.json"))
        && let Ok(mut avatars) =
            serde_json::from_slice::<std::collections::HashMap<String, String>>(&raw)
        && let Some(topics) = result["topics"].as_array_mut()
    {
        // Include each local thumbnail once, scoped to the current linked groups.
        for topic in topics {
            if let Some(photo) = topic["chat"].as_str().and_then(|id| avatars.remove(id))
                && photo.len() <= 134_000
                && (photo.starts_with("/9j/") || photo.starts_with("iVBORw0KGgo"))
            {
                topic["chat_avatar"] = json!(photo);
            }
        }
    }
    if let ["sessions", id, "permission-mode"] = segments.as_slice()
        && !app.access.phone
        && machine == "local"
        && app.daemon.managed_dir().is_some()
        && result["mode"].as_str().is_none_or(str::is_empty)
        && let Ok(session) = app
            .daemon
            .call(
                Method::GET,
                &format!("/v1/sessions/{id}"),
                &[],
                None,
                Credentials::Owner,
            )
            .await
        && session["session_id"] == *id
        && let Ok(Some(policy)) =
            tokio::task::spawn_blocking(move || crate::codex_policy::for_session(&session)).await
    {
        return Ok(Json(policy));
    }
    if sign_ins && payload.is_some() {
        return Ok(Json(json!({"id":result["id"]})));
    }
    if operation == "subscriptions" || sign_ins {
        let configured = result["agents"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|agent| agent["subscriptions"].as_array())
            .flatten()
            .any(|sub| sub["id"] == "kimi" && sub["signed_in"] == true);
        let accounts: Vec<_> = result["agents"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|_| !app.access.phone)
            .flat_map(|agent| {
                agent["subscriptions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(move |sub| {
                        let mut row = json!({"agent": agent["agent"], "id": sub["id"], "label": sub["label"],
                       "account": sub["account"], "signed_in": sub["signed_in"], "preferred":sub["preferred"]});
                        let windows: Vec<_> = sub["windows"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|w| matches!(w["window"].as_str(), Some("five_hour" | "seven_day")))
                            .map(|w| json!({"window": w["window"], "used_percentage": w["used_percentage"],
                                "resets_at": w["resets_at"], "observed_at": w["observed_at"]}))
                            .collect();
                        row["windows"] = json!(windows);
                        if sign_ins && sub["id"].as_str().is_some_and(crate::daemon::sign_in_id) {
                            row["login_command"] = sub["login_command"].clone();
                        }
                        row
                    })
            })
            .collect();
        Ok(Json(json!({ "kimi": configured, "accounts": accounts })))
    } else if operation == "settings" {
        Ok(Json(settings(&result)))
    } else {
        Ok(Json(result))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PastedImage {
    #[serde(rename = "type")]
    mime: String,
    data: String,
}

impl PastedImage {
    fn payload(self) -> Result<Value, Failure> {
        let ext = match self.mime.as_str() {
            "image/png" if self.data.starts_with("iVBORw0KGgo") => "png",
            "image/jpeg" if self.data.starts_with("/9j/") => "jpg",
            "image/gif" if self.data.starts_with("R0lGOD") => "gif",
            "image/webp" if self.data.starts_with("UklGR") && self.data.get(12..16) == Some("RUJQ") => "webp",
            _ => return Err(Failure::bad("Invalid clipboard image.")),
        };
        Ok(json!({"name": format!("clipboard.{ext}"), "type": self.mime, "data": self.data}))
    }
}

async fn body<T: DeserializeOwned>(request: Request) -> Result<T, Failure> {
    sized_body(request, 64 * 1024).await
}

async fn sized_body<T: DeserializeOwned>(request: Request, limit: usize) -> Result<T, Failure> {
    if !request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(';').next() == Some("application/json"))
    {
        return Err(Failure::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Send JSON.",
        ));
    }
    let data = to_bytes(request.into_body(), limit)
        .await
        .map_err(|_| Failure::new(StatusCode::PAYLOAD_TOO_LARGE, "The request is too large."))?;
    serde_json::from_slice(&data).map_err(|error| Failure::bad(error.to_string()))
}

fn identifier(id: &str) -> Result<&str, Failure> {
    if id.is_empty()
        || matches!(id, "." | "..")
        || id.len() > 200
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.:".contains(&c))
    {
        return Err(Failure::bad("Invalid item identifier."));
    }
    Ok(id)
}

fn target_path(access: &Access, machine: &str, path: &str) -> Result<String, Failure> {
    if machine == "local" {
        return Ok(path.into());
    }
    if access.phone {
        return Err(Failure::new(
            StatusCode::FORBIDDEN,
            "This phone is paired to one computer.",
        ));
    }
    Ok(format!("/v1/m/{}{path}", identifier(machine)?))
}

fn not_found() -> Failure {
    Failure::new(
        StatusCode::NOT_FOUND,
        "This workspace operation is unavailable.",
    )
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    code: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MachineLink {
    link: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Name {
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectFolder {
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    create: Option<NewFolder>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NewFolder {
    parent: String,
    name: String,
    #[serde(default)]
    git_init: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    team_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pinned: Option<bool>,
}

#[derive(Deserialize, Serialize)]
struct ProjectTeam {
    code: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NexusUnlink {
    chat: String,
    thread: u64,
    session: String,
    binding: String,
}

#[derive(Deserialize, Serialize)]
struct NexusBinding {
    chat: String,
    thread: Option<u64>,
    name: Option<String>,
    session: String,
}

#[derive(Deserialize, Serialize)]
struct NexusMessage {
    session: String,
    text: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Chat {
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BypassConsent {
    accepted: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    #[serde(skip_serializing_if = "Option::is_none")]
    default_folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    update_checks: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    memory: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    spawn_permission_mode: Option<String>,
}

fn settings(value: &Value) -> Value {
    json!({
        "default_folder": value["default_folder"],
        "update_checks": value["update_checks"],
        "memory": value["memory"],
        "spawn_permission_mode": value["spawn_permission_mode"],
    })
}

#[derive(Deserialize)]
struct TerminalQuery {
    client: String,
    since: Option<u64>,
}

async fn terminal(
    State(app): State<App>,
    Path((machine, session)): Path<(String, String)>,
    Query(query): Query<TerminalQuery>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, Failure> {
    let id = identifier(&session)?;
    let path = target_path(&app.access, &machine, &format!("/v1/agents/{id}/term"))?;
    let mut url = app.daemon.base()?;
    let origin = url.origin().ascii_serialization();
    url.set_scheme("ws").expect("http to ws");
    url.set_path(&path);
    url.query_pairs_mut()
        .append_pair("client", identifier(&query.client)?);
    if let Some(since) = query.since {
        url.query_pairs_mut()
            .append_pair("since", &since.to_string());
    }
    let protocols = headers
        .get(header::SEC_WEBSOCKET_PROTOCOL)
        .and_then(|protocols| protocols.to_str().ok())
        .unwrap_or_default();
    if !protocols
        .split(',')
        .map(str::trim)
        .any(|p| p == TERM_PROTOCOL)
    {
        return Err(Failure::bad("The terminal requires protocol v2."));
    }
    let token = protocols
        .split(',')
        .map(str::trim)
        .find_map(|p| p.strip_prefix("caprock.device."))
        .and_then(|token| HeaderValue::from_str(token).ok());
    if app.access.phone && token.is_none() {
        return Err(Failure::new(
            StatusCode::UNAUTHORIZED,
            "Pair this phone first.",
        ));
    }
    let mut upstream = url
        .as_str()
        .into_client_request()
        .map_err(|_| Failure::bad("Invalid terminal request."))?;
    let upstream_headers = upstream.headers_mut();
    upstream_headers.insert(
        header::SEC_WEBSOCKET_PROTOCOL,
        HeaderValue::from_static(TERM_PROTOCOL),
    );
    if !app.access.phone {
        upstream_headers.insert(
            header::ORIGIN,
            HeaderValue::from_str(&origin).expect("loopback origin"),
        );
    }
    app.access
        .credentials(token.as_ref())
        .apply(upstream_headers);
    let (socket, response) = timeout(Duration::from_secs(15), connect_async(upstream))
        .await
        .map_err(|_| {
            Failure::new(
                StatusCode::GATEWAY_TIMEOUT,
                "The terminal handshake timed out.",
            )
        })?
        .map_err(|err| match err {
            wire::Error::Http(response) => {
                Failure::new(response.status(), "Caprock refused this terminal.")
            }
            _ => Failure::new(StatusCode::BAD_GATEWAY, "The terminal connection failed."),
        })?;
    if response.headers().get(header::SEC_WEBSOCKET_PROTOCOL)
        != Some(&HeaderValue::from_static(TERM_PROTOCOL))
    {
        return Err(Failure::new(
            StatusCode::BAD_GATEWAY,
            "This daemon does not support terminal protocol v2.",
        ));
    }
    Ok(upgrade
        .protocols([TERM_PROTOCOL])
        .max_message_size(1024 * 1024)
        .on_upgrade(move |browser| bridge(browser, socket)))
}

async fn bridge(
    mut browser: WebSocket,
    mut daemon: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
) {
    // Each WebSocket endpoint answers control pings on its own connection.
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
    loop {
        tokio::select! {
            incoming = browser.recv() => {
                let message = match incoming {
                    Some(Ok(Message::Text(text))) => wire::Message::Text(text.as_str().into()),
                    Some(Ok(Message::Binary(data))) => wire::Message::Binary(data),
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => break,
                };
                if daemon.send(message).await.is_err() { break; }
            }
            incoming = daemon.next() => {
                let (message, closing) = match incoming {
                    Some(Ok(wire::Message::Text(text))) => (Message::Text(text.as_str().into()), false),
                    Some(Ok(wire::Message::Binary(data))) => (Message::Binary(data), false),
                    Some(Ok(wire::Message::Close(frame))) => (
                        Message::Close(frame.map(|f| CloseFrame {
                            code: u16::from(f.code),
                            reason: f.reason.as_str().into(),
                        })), true,
                    ),
                    Some(Ok(wire::Message::Ping(_) | wire::Message::Pong(_))) => {
                        if daemon.flush().await.is_err() { break; }
                        continue;
                    }
                    _ => (
                        Message::Close(Some(CloseFrame {
                            code: u16::from(CloseCode::Away),
                            reason: "Daemon connection closed".into(),
                        })), true,
                    ),
                };
                if browser.send(message).await.is_err() || closing { break; }
            }
        }
    }
}

#[cfg(test)]
mod tests;
