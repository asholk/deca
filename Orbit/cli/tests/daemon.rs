// Daemon HTTP API (contracts/daemon.schema.json): security middleware, sessions, events, assets,
// settings, shutdown. Driven through `tower::ServiceExt::oneshot` on the router (no sockets);
// the peer address is injected as `ConnectInfo`.
use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use argolink::client::ServerApi;
use argolink::config::Config;
use argolink::daemon::http::{ByteRange, host_allowed, origin_allowed, parse_range, reference_fields, token_matches};
use argolink::daemon::{AppState, router};
use argolink::error::{ApiError, ErrorCode};
use argolink::ids::new_id;
use argolink::wire::*;
use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode};
use serde_json::{Value, json};
use tower::ServiceExt;

const LISTEN: &str = "127.0.0.1:47851";
const HOST: &str = "127.0.0.1:47851";
const LOOPBACK_PEER: &str = "127.0.0.1:50000";
const REMOTE_PEER: &str = "192.168.1.5:50000";

// ---------- mock gateway ----------

fn token_response(n: usize) -> TokenResponse {
    serde_json::from_value(json!({
        "tokenType": "Bearer",
        "accessToken": format!("dev-access-{n}-aaaaaaaaaaaaaaaaaaaa"),
        "expiresIn": 3600,
        "refreshToken": format!("dev-refresh-{n}"),
        "refreshExpiresAt": "2027-01-01T00:00:00.000Z",
        "sessionId": "sid_dev",
        "sessionKind": "device",
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
    }))
    .expect("TokenResponse")
}

fn me_response() -> MeResponse {
    serde_json::from_value(json!({
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
        "company": null,
        "budget": null,
        "canGenerate": true,
        "blockedReason": null,
        "serverTime": "2026-10-28T00:00:00.000Z",
    }))
    .expect("MeResponse")
}

fn nope<T>(what: &str) -> Result<T, ApiError> {
    Err(ApiError::not_implemented(what))
}

#[derive(Default)]
struct MockApi {
    refresh_calls: AtomicUsize,
    me_calls: AtomicUsize,
    /// When set, `me` fails with this code.
    me_error: Mutex<Option<ErrorCode>>,
    /// Last query passed to `usage`.
    usage_query: Mutex<Option<Value>>,
}

#[async_trait::async_trait]
impl ServerApi for MockApi {
    async fn token_exchange(&self, _c: &str, _v: &str) -> Result<TokenResponse, ApiError> {
        nope("token_exchange")
    }
    async fn refresh(&self, _rt: &str) -> Result<TokenResponse, ApiError> {
        let n = self.refresh_calls.fetch_add(1, Ordering::SeqCst) + 1;
        Ok(token_response(n))
    }
    async fn logout(&self, _rt: &str) -> Result<(), ApiError> {
        Ok(())
    }
    async fn create_device_session(&self, _at: &str, _r: &DeviceRequest) -> Result<TokenResponse, ApiError> {
        Ok(token_response(0))
    }
    async fn me(&self, _at: &str) -> Result<MeResponse, ApiError> {
        self.me_calls.fetch_add(1, Ordering::SeqCst);
        if let Some(code) = *self.me_error.lock().unwrap() {
            return Err(ApiError::new(code, "test"));
        }
        Ok(me_response())
    }
    async fn catalog(&self, _at: &str, _e: Option<&str>) -> Result<Option<CatalogResponse>, ApiError> {
        nope("catalog")
    }
    async fn quote(&self, _at: &str, _r: &QuoteRequest) -> Result<QuoteResponse, ApiError> {
        nope("quote")
    }
    async fn upload(&self, _at: &str, _b: Vec<u8>, _m: &str, _f: Option<&str>) -> Result<Upload, ApiError> {
        nope("upload")
    }
    async fn submit_job(&self, _at: &str, _r: &JobSubmitRequest, _k: &str) -> Result<(Job, bool), ApiError> {
        nope("submit_job")
    }
    async fn get_job(&self, _at: &str, _id: &str) -> Result<Job, ApiError> {
        nope("get_job")
    }
    async fn list_jobs(&self, _at: &str, _q: &JobListQuery) -> Result<JobListResponse, ApiError> {
        nope("list_jobs")
    }
    async fn cancel_job(&self, _at: &str, _id: &str) -> Result<Job, ApiError> {
        nope("cancel_job")
    }
    async fn cancel_by_key(&self, _at: &str, _r: &JobSubmitRequest, _k: &str) -> Result<Job, ApiError> {
        nope("cancel_by_key")
    }
    async fn download_asset(&self, _at: &str, _id: &str, _n: u32, _o: u64, _d: &mut tokio::fs::File) -> Result<u64, ApiError> {
        nope("download_asset")
    }
    async fn ack_job(&self, _at: &str, _id: &str) -> Result<AckResponse, ApiError> {
        nope("ack_job")
    }
    async fn usage(&self, _at: &str, q: &UsageQuery) -> Result<UsageListResponse, ApiError> {
        *self.usage_query.lock().unwrap() = Some(serde_json::to_value(q).unwrap());
        Ok(serde_json::from_value(json!({
            "items": [],
            "nextCursor": null,
            "totals": { "count": 0, "cost": "0.000000", "held": "0.000000" },
        }))
        .expect("UsageListResponse"))
    }
}

// ---------- harness ----------

struct Env {
    _dir: tempfile::TempDir,
    dir: std::path::PathBuf,
    state: AppState,
    app: Router,
    api: Arc<MockApi>,
    token: String,
}

fn seed_session(dir: &std::path::Path) {
    let s = json!({
        "serverUrl": "http://127.0.0.1:9",
        "refreshToken": "dev-refresh-0",
        "sessionId": "sid_dev",
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
        "savedAt": "2026-10-01T00:00:00.000Z",
        "sessionKind": "device",
    });
    std::fs::write(dir.join("session.json"), serde_json::to_vec(&s).unwrap()).unwrap();
}

fn env_with(signed_in: bool, allow_remote: bool) -> Env {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    if signed_in {
        seed_session(&dir);
    }
    let mut cfg = Config::generate();
    cfg.allow_remote = allow_remote;
    if allow_remote {
        cfg.bind = "0.0.0.0".into();
    }
    let token = cfg.token.clone();
    let api = Arc::new(MockApi::default());
    let listening: SocketAddr = LISTEN.parse().unwrap();
    let state = AppState::build(cfg, dir.clone(), api.clone(), listening).expect("AppState::build");
    let app = router(state.clone());
    Env { _dir: tmp, dir, state, app, api, token }
}

fn env() -> Env {
    env_with(false, false)
}

/// Request builder with sane defaults: Host 127.0.0.1:47851, valid bearer, loopback peer.
struct Req {
    method: String,
    uri: String,
    headers: Vec<(String, String)>,
    body: Option<Vec<u8>>,
    peer: Option<SocketAddr>,
    token: Option<String>,
}

impl Env {
    fn req(&self, method: &str, uri: &str) -> Req {
        Req {
            method: method.into(),
            uri: uri.into(),
            headers: vec![("host".into(), HOST.into())],
            body: None,
            peer: Some(LOOPBACK_PEER.parse().unwrap()),
            token: Some(self.token.clone()),
        }
    }

    async fn send(&self, r: Req) -> (StatusCode, HeaderMap, Vec<u8>) {
        let mut b = Request::builder().method(r.method.as_str()).uri(r.uri.as_str());
        for (k, v) in &r.headers {
            b = b.header(k.as_str(), v.as_str());
        }
        if let Some(t) = &r.token {
            b = b.header("authorization", format!("Bearer {t}"));
        }
        let has_body = r.body.is_some();
        if has_body {
            b = b.header("content-type", "application/json");
        }
        let mut req = b.body(Body::from(r.body.unwrap_or_default())).unwrap();
        if let Some(p) = r.peer {
            req.extensions_mut().insert(ConnectInfo(p));
        }
        let resp = self.app.clone().oneshot(req).await.unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        (status, headers, bytes.to_vec())
    }

    async fn json(&self, r: Req) -> (StatusCode, Value) {
        let (s, _, b) = self.send(r).await;
        let v = if b.is_empty() { Value::Null } else { serde_json::from_slice(&b).unwrap_or(Value::Null) };
        (s, v)
    }

    async fn create_session(&self) -> String {
        let (s, v) = self.json(self.req("POST", "/api/sessions").body(json!({ "title": "Тест" }))).await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
        v["id"].as_str().unwrap().to_string()
    }
}

impl Req {
    fn body(mut self, v: Value) -> Self {
        self.body = Some(serde_json::to_vec(&v).unwrap());
        self
    }
    fn raw_body(mut self, b: Vec<u8>) -> Self {
        self.body = Some(b);
        self
    }
    fn header(mut self, k: &str, v: &str) -> Self {
        self.headers.retain(|(name, _)| !name.eq_ignore_ascii_case(k));
        self.headers.push((k.to_string(), v.to_string()));
        self
    }
    fn no_token(mut self) -> Self {
        self.token = None;
        self
    }
    fn token(mut self, t: &str) -> Self {
        self.token = Some(t.to_string());
        self
    }
    fn peer(mut self, p: Option<&str>) -> Self {
        self.peer = p.map(|s| s.parse().unwrap());
        self
    }
}

fn code(v: &Value) -> &str {
    v["error"]["code"].as_str().unwrap_or("")
}

// ---------- health / auth middleware ----------

#[tokio::test]
async fn health_is_public_and_reports_identity() {
    let e = env();
    let (s, v) = e.json(e.req("GET", "/health").no_token()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["ok"], json!(true));
    assert_eq!(v["apiVersion"], json!(1));
    assert_eq!(v["pid"], json!(std::process::id()));
    assert_eq!(v["machineId"].as_str().unwrap(), e.state.cfg.read().await.machine_id);
    assert_eq!(v["signedIn"], json!(false));
    assert!(v.get("user").is_some() && v.get("serverUrl").is_some(), "required nullable fields: {v}");
}

#[tokio::test]
async fn health_reports_signed_in_user() {
    let e = env_with(true, false);
    let (s, v) = e.json(e.req("GET", "/health").no_token()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["signedIn"], json!(true));
    assert_eq!(v["user"]["email"], json!("a@example.com"));
}

#[tokio::test]
async fn bearer_missing_or_wrong_is_401() {
    let e = env();
    let (s, v) = e.json(e.req("GET", "/api/sessions").no_token()).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(code(&v), "unauthorized");

    let wrong = "0".repeat(64);
    let (s, v) = e.json(e.req("GET", "/api/sessions").token(&wrong)).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(code(&v), "unauthorized");

    // A prefix of the right token is not enough.
    let prefix = e.token[..32].to_string();
    let (s, _) = e.json(e.req("GET", "/api/sessions").token(&prefix)).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    let (s, v) = e.json(e.req("GET", "/api/sessions")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["items"], json!([]));

    // Scheme is case-insensitive.
    let lower = format!("bearer {}", e.token);
    let (s, _) = e.json(e.req("GET", "/api/sessions").no_token().header("authorization", &lower)).await;
    assert_eq!(s, StatusCode::OK);
}

#[test]
fn token_comparison_is_exact() {
    let t = "a".repeat(64);
    assert!(token_matches(&t, &t.clone()));
    assert!(!token_matches(&t, &"b".repeat(64)));
    assert!(!token_matches(&t, &"a".repeat(63)));
    assert!(!token_matches(&t, ""));
    assert!(!token_matches("", "x"));
}

#[test]
fn host_rules() {
    assert!(host_allowed("127.0.0.1:47851", 47851, false));
    assert!(host_allowed("localhost:47851", 47851, false));
    assert!(host_allowed("LOCALHOST:47851", 47851, false));
    assert!(host_allowed("[::1]:47851", 47851, false));
    assert!(!host_allowed("127.0.0.1", 47851, false), "port is required");
    assert!(!host_allowed("127.0.0.1:1", 47851, false));
    assert!(!host_allowed("evil.example:47851", 47851, false));
    assert!(!host_allowed("192.168.1.10:47851", 47851, false));
    assert!(host_allowed("192.168.1.10:47851", 47851, true));
    assert!(host_allowed("[fe80::1]:47851", 47851, true));
    assert!(!host_allowed("evil.example:47851", 47851, true), "names stay forbidden with allowRemote");
    assert!(!host_allowed("[::1]", 47851, false));
}

#[test]
fn origin_rules() {
    for o in ["app://obsidian.md", "capacitor://localhost", "http://localhost", "https://localhost"] {
        assert!(origin_allowed(o), "{o}");
    }
    for o in ["https://evil.example", "null", "http://localhost:3000", "app://obsidian.md.evil"] {
        assert!(!origin_allowed(o), "{o}");
    }
}

#[tokio::test]
async fn foreign_host_is_rejected_before_auth() {
    let e = env();
    let (s, v) = e.json(e.req("GET", "/health").no_token().header("host", "evil.example:47851")).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(code(&v), "origin_forbidden");

    let (s, v) = e.json(e.req("GET", "/api/sessions").header("host", "192.168.1.10:47851")).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(code(&v), "origin_forbidden");

    let (s, _) = e.json(e.req("GET", "/api/sessions").header("host", "localhost:47851")).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = e.json(e.req("GET", "/api/sessions").header("host", "[::1]:47851")).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn allow_remote_accepts_lan_ip_hosts() {
    let e = env_with(false, true);
    let (s, _) = e.json(e.req("GET", "/api/sessions").header("host", "192.168.1.10:47851").peer(Some(REMOTE_PEER))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = e.json(e.req("GET", "/health").no_token().header("host", "rebind.example:47851")).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(code(&v), "origin_forbidden");
}

#[tokio::test]
async fn origin_allowlist_and_cors() {
    let e = env();
    let (s, _, b) = e.send(e.req("GET", "/health").no_token().header("origin", "https://evil.example")).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(code(&serde_json::from_slice(&b).unwrap()), "origin_forbidden");

    let (s, h, _) = e.send(e.req("GET", "/api/sessions").header("origin", "app://obsidian.md")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(h["access-control-allow-origin"], "app://obsidian.md");

    // Preflight needs no token.
    let (s, h, _) = e
        .send(
            e.req("OPTIONS", "/api/sessions")
                .no_token()
                .header("origin", "capacitor://localhost")
                .header("access-control-request-method", "POST"),
        )
        .await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(h["access-control-allow-origin"], "capacitor://localhost");
    let allow = h["access-control-allow-headers"].to_str().unwrap().to_ascii_lowercase();
    for name in ["authorization", "content-type", "idempotency-key"] {
        assert!(allow.contains(name), "{allow}");
    }
}

#[tokio::test]
async fn unknown_route_uses_the_error_envelope() {
    let e = env();
    let (s, v) = e.json(e.req("GET", "/api/nope")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "not_found");
}

#[tokio::test]
async fn oversized_json_body_is_413() {
    let e = env();
    let big = format!("{{\"title\":\"{}\"}}", "x".repeat(2 * 1024 * 1024));
    let (s, v) = e.json(e.req("POST", "/api/sessions").raw_body(big.into_bytes())).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(code(&v), "payload_too_large");

    let (s, v) = e.json(e.req("POST", "/api/sessions").raw_body(b"{not json".to_vec())).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(code(&v), "bad_request");
}

// ---------- loopback-only actions ----------

#[tokio::test]
async fn local_routes_refuse_remote_and_unknown_peers() {
    let e = env_with(false, true);
    let lan_host = "192.168.1.10:47851";
    let cases: Vec<(&str, &str, Option<Value>)> = vec![
        ("PUT", "/api/settings", Some(json!({ "port": 48000 }))),
        ("POST", "/api/auth", Some(json!({ "serverUrl": "http://127.0.0.1:9", "accessToken": "x" }))),
        ("DELETE", "/api/auth", None),
        ("POST", "/api/shutdown", None),
        ("POST", "/api/shutdown/idle", None),
    ];
    for (m, uri, body) in &cases {
        for peer in [Some(REMOTE_PEER), None] {
            let mut r = e.req(m, uri).header("host", lan_host).peer(peer);
            if let Some(b) = body {
                r = r.body(b.clone());
            }
            let (s, v) = e.json(r).await;
            assert_eq!(s, StatusCode::FORBIDDEN, "{m} {uri} from {peer:?}: {v}");
            assert_eq!(code(&v), "forbidden");
        }
    }
    assert!(!e.state.shutdown.is_cancelled());
    // Read-only settings stay available remotely.
    let (s, _) = e.json(e.req("GET", "/api/settings").header("host", lan_host).peer(Some(REMOTE_PEER))).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn remote_peer_cannot_send_local_paths() {
    let e = env_with(true, true);
    let id = e.create_session().await;
    let body = json!({
        "prompt": "кот",
        "model": "gpt-image-2",
        "references": [{ "path": "C:\\Windows\\win.ini" }],
    });
    let r = e.req("POST", &format!("/api/sessions/{id}/send")).header("host", "192.168.1.10:47851").peer(Some(REMOTE_PEER));
    let (s, v) = e.json(r.body(body)).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{v}");
    assert_eq!(code(&v), "forbidden");
}

#[tokio::test]
async fn shutdown_requires_token_and_stops_accepting() {
    let e = env();
    let (s, v) = e.json(e.req("POST", "/api/shutdown").no_token()).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(code(&v), "unauthorized");
    assert!(!e.state.shutdown.is_cancelled());

    let (s, v) = e.json(e.req("POST", "/api/shutdown")).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    assert_eq!(v, json!({ "ok": true }));
    assert!(e.state.shutdown.is_cancelled());
    assert!(!e.state.accepting.load(Ordering::SeqCst));
}

#[tokio::test]
async fn shutdown_idle_without_jobs_succeeds() {
    let e = env();
    let (s, _) = e.json(e.req("POST", "/api/shutdown/idle")).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    assert!(e.state.shutdown.is_cancelled());
}

// ---------- sessions / send ----------

#[tokio::test]
async fn active_jobs_block_session_delete_and_idle_shutdown() {
    let e = env_with(true, false);
    let id = e.create_session().await;
    let body = json!({ "prompt": "рыжий кот", "model": "gpt-image-2" });
    let (s, v) = e.json(e.req("POST", &format!("/api/sessions/{id}/send")).header("idempotency-key", "k-1").body(body.clone())).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["replayed"], json!(false));
    let job_id = v["localJobId"].as_str().unwrap().to_string();

    // Same Idempotency-Key -> the original response.
    let (s, v2) = e.json(e.req("POST", &format!("/api/sessions/{id}/send")).header("idempotency-key", "k-1").body(body)).await;
    assert_eq!(s, StatusCode::ACCEPTED);
    assert_eq!(v2["replayed"], json!(true));
    assert_eq!(v2["localJobId"], json!(job_id));

    let (s, v) = e.json(e.req("GET", &format!("/api/jobs/{job_id}"))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["active"], json!(true));
    let (s, v) = e.json(e.req("GET", &format!("/api/jobs?sessionId={id}&active=true"))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["items"].as_array().unwrap().len(), 1);

    let (s, v) = e.json(e.req("DELETE", &format!("/api/sessions/{id}"))).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "daemon_busy");
    let (s, v) = e.json(e.req("POST", "/api/shutdown/idle")).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "daemon_busy");
    assert!(!e.state.shutdown.is_cancelled());
    let (s, v) = e.json(e.req("DELETE", "/api/auth")).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "daemon_busy");
}

#[tokio::test]
async fn send_checks_session_sign_in_and_model() {
    let e = env();
    let id = e.create_session().await;
    let body = json!({ "prompt": "кот", "model": "gpt-image-2" });
    let (s, v) = e.json(e.req("POST", &format!("/api/sessions/{id}/send")).body(body.clone())).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "not_signed_in");

    let e = env_with(true, false);
    let (s, v) = e.json(e.req("POST", "/api/sessions/chs_01JNOPENOPENOPENOPENOPENOP/send").body(body)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "session_not_found");

    let id = e.create_session().await;
    let (s, v) = e.json(e.req("POST", &format!("/api/sessions/{id}/send")).body(json!({ "prompt": "кот", "model": "no-such-model" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(code(&v), "model_unknown");

    let bad = json!({ "prompt": "кот", "model": "gpt-image-2", "params": { "no_such_param": 1 } });
    let (s, v) = e.json(e.req("POST", &format!("/api/sessions/{id}/send")).body(bad)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(code(&v), "invalid_params");
}

#[tokio::test]
async fn session_crud_and_delete_removes_assets() {
    let e = env();
    let id = e.create_session().await;
    let (s, v) = e.json(e.req("PATCH", &format!("/api/sessions/{id}")).body(json!({ "title": "Новое имя" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["title"], json!("Новое имя"));

    let dir = e.state.assets.session_dir(&id);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("ref-0123456789abcdef.png"), b"png").unwrap();

    let (s, v) = e.json(e.req("DELETE", &format!("/api/sessions/{id}"))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v, json!({ "ok": true }));
    assert!(!dir.exists(), "assets of the session are removed");

    let (s, v) = e.json(e.req("GET", &format!("/api/sessions/{id}"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "session_not_found");
    let (s, v) = e.json(e.req("DELETE", &format!("/api/sessions/{id}"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "session_not_found");
}

#[tokio::test]
async fn delete_assets_false_keeps_files() {
    let e = env();
    let id = e.create_session().await;
    let dir = e.state.assets.session_dir(&id);
    std::fs::create_dir_all(&dir).unwrap();
    let (s, _) = e.json(e.req("DELETE", &format!("/api/sessions/{id}?deleteAssets=false"))).await;
    assert_eq!(s, StatusCode::OK);
    assert!(dir.exists());
}

// ---------- events ----------

#[tokio::test]
async fn events_are_paged_with_cursor() {
    let e = env();
    let id = e.create_session().await;
    for i in 0..5 {
        let entry = Entry { id: new_id("ent"), role: EntryRole::User, ts: 1_000 + i, text: format!("m{i}"), ..Default::default() };
        e.state.store.upsert_entry(&id, &entry).unwrap();
    }

    let (s, p1) = e.json(e.req("GET", &format!("/api/sessions/{id}/events?limit=2"))).await;
    assert_eq!(s, StatusCode::OK, "{p1}");
    assert_eq!(p1["entries"].as_array().unwrap().len(), 2);
    assert_eq!(p1["hasMore"], json!(true));
    assert_eq!(p1["reset"], json!(false));
    assert_eq!(p1["sessionId"], json!(id));

    let mut cursor = p1["cursor"].as_str().unwrap().to_string();
    let mut seen = 2;
    loop {
        let (s, p) = e.json(e.req("GET", &format!("/api/sessions/{id}/events?after={cursor}&limit=2"))).await;
        assert_eq!(s, StatusCode::OK);
        seen += p["entries"].as_array().unwrap().len();
        cursor = p["cursor"].as_str().unwrap().to_string();
        if p["hasMore"] == json!(false) {
            break;
        }
    }
    assert_eq!(seen, 5);

    // Nothing new after the last cursor.
    let (_, p) = e.json(e.req("GET", &format!("/api/sessions/{id}/events?after={cursor}"))).await;
    assert_eq!(p["entries"], json!([]));
    assert_eq!(p["hasMore"], json!(false));

    // A cursor of another epoch restarts the feed.
    let (_, p) = e.json(e.req("GET", &format!("/api/sessions/{id}/events?after=deadbeef:1"))).await;
    assert_eq!(p["reset"], json!(true));
    assert_eq!(p["entries"].as_array().unwrap().len(), 5);

    let (s, v) = e.json(e.req("GET", &format!("/api/sessions/{id}/events?limit=0"))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(code(&v), "bad_request");
    let (s, _) = e.json(e.req("GET", &format!("/api/sessions/{id}/events?limit=1001"))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v) = e.json(e.req("GET", "/api/sessions/chs_01JNOPENOPENOPENOPENOPENOP/events")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "session_not_found");
}

// ---------- assets ----------

#[test]
fn range_parsing() {
    assert_eq!(parse_range(None, 10), ByteRange::Full);
    assert_eq!(parse_range(Some("bytes=2-5"), 10), ByteRange::Partial(2, 5));
    assert_eq!(parse_range(Some("bytes=2-"), 10), ByteRange::Partial(2, 9));
    assert_eq!(parse_range(Some("bytes=-3"), 10), ByteRange::Partial(7, 9));
    assert_eq!(parse_range(Some("bytes=-30"), 10), ByteRange::Partial(0, 9));
    assert_eq!(parse_range(Some("bytes=5-100"), 10), ByteRange::Partial(5, 9));
    assert_eq!(parse_range(Some("bytes=10-"), 10), ByteRange::Unsatisfiable);
    assert_eq!(parse_range(Some("bytes=-0"), 10), ByteRange::Unsatisfiable);
    assert_eq!(parse_range(Some("bytes=0-0"), 0), ByteRange::Unsatisfiable);
    assert_eq!(parse_range(Some("bytes=5-2"), 10), ByteRange::Full);
    assert_eq!(parse_range(Some("bytes=0-1,4-5"), 10), ByteRange::Full);
    assert_eq!(parse_range(Some("items=0-1"), 10), ByteRange::Full);
}

#[tokio::test]
async fn asset_streaming_supports_ranges() {
    let e = env();
    let id = e.create_session().await;
    let data: Vec<u8> = (0u8..100).collect();
    let dir = e.state.assets.session_dir(&id);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("ref-0123456789abcdef.png"), &data).unwrap();
    let uri = format!("/api/sessions/{id}/assets/ref-0123456789abcdef");

    let (s, h, b) = e.send(e.req("GET", &uri)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(b, data);
    assert_eq!(h["content-type"], "image/png");
    assert_eq!(h["accept-ranges"], "bytes");
    let etag = h["etag"].to_str().unwrap().to_string();
    use sha2::Digest;
    assert_eq!(etag, format!("\"{}\"", hex::encode(sha2::Sha256::digest(&data))));

    let (s, h, b) = e.send(e.req("GET", &uri).header("range", "bytes=10-19")).await;
    assert_eq!(s, StatusCode::PARTIAL_CONTENT);
    assert_eq!(b, data[10..20].to_vec());
    assert_eq!(h["content-range"], "bytes 10-19/100");
    assert_eq!(h["content-length"], "10");

    let (s, _, b) = e.send(e.req("GET", &uri).header("range", "bytes=-5")).await;
    assert_eq!(s, StatusCode::PARTIAL_CONTENT);
    assert_eq!(b, data[95..].to_vec());

    let (s, h, b) = e.send(e.req("GET", &uri).header("range", "bytes=100-")).await;
    assert_eq!(s, StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(h["content-range"], "bytes */100");
    assert_eq!(code(&serde_json::from_slice(&b).unwrap()), "range_not_satisfiable");

    let (s, _, _) = e.send(e.req("GET", &uri).header("if-none-match", &etag)).await;
    assert_eq!(s, StatusCode::NOT_MODIFIED);

    let (s, v) = e.json(e.req("GET", &format!("/api/sessions/{id}/assets/ref-ffffffffffffffff"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "asset_not_found");
    let (s, v) = e.json(e.req("GET", "/api/sessions/chs_01JNOPENOPENOPENOPENOPENOP/assets/ref-0123456789abcdef")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(code(&v), "session_not_found");
    let (s, _) = e.json(e.req("GET", &format!("/api/sessions/{id}/assets/..%2Fconfig"))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ---------- settings ----------

#[tokio::test]
async fn settings_update_is_persisted_and_flags_restart() {
    let e = env();
    let (s, v) = e.json(e.req("GET", "/api/settings")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["port"], json!(47851));
    assert_eq!(v["listening"], json!(LISTEN));
    assert_eq!(v["allowRemote"], json!(false));

    let (s, v) = e.json(e.req("PUT", "/api/settings").body(json!({ "port": 48000 }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["restartRequired"], json!(true));
    assert_eq!(v["settings"]["port"], json!(48000));
    assert_eq!(v["settings"]["listening"], json!(LISTEN), "still listening on the old port");

    let on_disk: Value = serde_json::from_slice(&std::fs::read(e.dir.join("config.json")).unwrap()).unwrap();
    assert_eq!(on_disk["port"], json!(48000));
    assert_eq!(on_disk["token"], json!(e.token), "token survives the rewrite");

    // Back to the running value: no restart needed.
    let (s, v) = e.json(e.req("PUT", "/api/settings").body(json!({ "port": 47851 }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["restartRequired"], json!(false));

    for bad in [json!({}), json!({ "bind": "not-an-ip" }), json!({ "port": 80 }), json!({ "foo": 1 }), json!({ "serverUrl": "ftp://x" })] {
        let (s, v) = e.json(e.req("PUT", "/api/settings").body(bad.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad} -> {v}");
        assert_eq!(code(&v), "bad_request");
    }
}

#[tokio::test]
async fn settings_server_url_change_signs_out() {
    let e = env_with(true, false);
    let (s, v) = e.json(e.req("PUT", "/api/settings").body(json!({ "serverUrl": "https://argolink.example" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["restartRequired"], json!(false));
    assert_eq!(v["settings"]["serverUrl"], json!("https://argolink.example"));
    assert!(!e.state.auth.status().await.signed_in);
}

// ---------- auth / budget ----------

#[tokio::test]
async fn auth_status_and_sign_out() {
    let e = env_with(true, false);
    let (s, v) = e.json(e.req("GET", "/api/auth")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["signedIn"], json!(true));
    let (s, v) = e.json(e.req("DELETE", "/api/auth")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["signedIn"], json!(false));
    assert!(!e.dir.join("session.json").exists());
}

#[tokio::test]
async fn budget_is_proxied_and_cached() {
    let e = env_with(true, false);
    let (s, v) = e.json(e.req("GET", "/api/budget")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["user"]["email"], json!("a@example.com"));
    let (s, _) = e.json(e.req("GET", "/api/budget")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(e.api.me_calls.load(Ordering::SeqCst), 1, "second call is served from the 15 s cache");
}

#[tokio::test]
async fn budget_maps_server_auth_problems_to_not_signed_in() {
    let e = env();
    let (s, v) = e.json(e.req("GET", "/api/budget")).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "not_signed_in");

    let e = env_with(true, false);
    *e.api.me_error.lock().unwrap() = Some(ErrorCode::Unauthorized);
    let (s, v) = e.json(e.req("GET", "/api/budget")).await;
    assert_ne!(s, StatusCode::UNAUTHORIZED, "the daemon never answers 401 for server auth: {v}");
    assert_eq!(code(&v), "not_signed_in");

    *e.api.me_error.lock().unwrap() = Some(ErrorCode::UserDisabled);
    let (s, v) = e.json(e.req("GET", "/api/budget")).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(code(&v), "user_disabled");
}

#[tokio::test]
async fn usage_is_proxied_with_query() {
    let e = env_with(true, false);
    let (s, v) = e.json(e.req("GET", "/api/usage?month=2026-10&limit=10")).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["totals"]["count"], json!(0));
    let q = e.api.usage_query.lock().unwrap().clone().unwrap();
    assert_eq!(q["month"], json!("2026-10"));
    assert_eq!(q["limit"], json!(10));

    let e = env();
    let (s, v) = e.json(e.req("GET", "/api/usage")).await;
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "not_signed_in");
}

// ---------- reference placement ----------

fn data_ref(field: Option<&str>) -> SendReference {
    SendReference {
        data: Some("iVBORw0KGgo=".into()),
        mime: Some("image/png".into()),
        field: field.map(str::to_string),
        ..Default::default()
    }
}

#[test]
fn reference_fields_follow_explicit_field_and_defaults() {
    let catalog = argolink::catalog::embedded().unwrap();
    let empty = serde_json::Map::new();

    // Image model: only an image[] field.
    let gpt = catalog.model("gpt-image-2").unwrap();
    let f = reference_fields(gpt, &empty, &[data_ref(None), data_ref(None)]).unwrap();
    assert_eq!(f, vec!["images", "images"]);
    let err = reference_fields(gpt, &empty, &[data_ref(Some("start_image"))]).unwrap_err();
    assert_eq!(err.code, ErrorCode::ReferenceInvalid);

    // Video model: first frame first, then reference_images.
    let seed = catalog.model("seedance-2.0").unwrap();
    let f = reference_fields(seed, &empty, &[data_ref(None), data_ref(None), data_ref(None)]).unwrap();
    assert_eq!(f, vec!["start_image", "reference_images", "reference_images"]);
    let f = reference_fields(seed, &empty, &[data_ref(Some("end_image")), data_ref(None)]).unwrap();
    assert_eq!(f, vec!["end_image", "start_image"]);
    let f = reference_fields(seed, &empty, &[data_ref(None), data_ref(Some("start_image"))]).unwrap();
    assert_eq!(f, vec!["reference_images", "start_image"], "first frame taken -> image[] field");
    let err = reference_fields(seed, &empty, &[data_ref(Some("start_image")), data_ref(Some("start_image"))]).unwrap_err();
    assert_eq!(err.code, ErrorCode::ReferenceInvalid);

    // grok video: first frame field is `image`.
    let grok = catalog.model("grok-imagine-video-1.5").unwrap();
    assert_eq!(reference_fields(grok, &empty, &[data_ref(None)]).unwrap(), vec!["image"]);

    // A field set in params cannot also be filled from references.
    let mut params = serde_json::Map::new();
    params.insert("images".into(), json!(["upload:upl_01JTESTTESTTESTTESTTESTTE1"]));
    let err = reference_fields(gpt, &params, &[data_ref(Some("images"))]).unwrap_err();
    assert_eq!(err.code, ErrorCode::ReferenceInvalid);
}

// ---------- review fixes ----------

fn png_file(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&[0u8; 32]);
    let p = dir.join(name);
    std::fs::write(&p, png).unwrap();
    p
}

#[tokio::test]
async fn repeated_send_is_replayed_before_references_are_read_and_feed_links_entries() {
    let e = env_with(true, false);
    let id = e.create_session().await;
    let files = tempfile::tempdir().unwrap();
    let path = png_file(files.path(), "ref.png");
    let body = json!({
        "prompt": "перекрась",
        "model": "gpt-image-2",
        "references": [{ "path": path.to_string_lossy() }],
    });
    let uri = format!("/api/sessions/{id}/send");
    let (s, first) = e.json(e.req("POST", &uri).header("idempotency-key", "send-1").body(body.clone())).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{first}");

    // The original file is gone: the replay still answers with the accepted job.
    std::fs::remove_file(&path).unwrap();
    let (s, again) = e.json(e.req("POST", &uri).header("idempotency-key", "send-1").body(body)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{again}");
    assert_eq!(again["replayed"], json!(true));
    assert_eq!(again["localJobId"], first["localJobId"]);

    // The feed: the user reference names its catalog field; the assistant entry names its user entry.
    let (s, page) = e.json(e.req("GET", &format!("/api/sessions/{id}/events"))).await;
    assert_eq!(s, StatusCode::OK);
    let entries = page["entries"].as_array().unwrap();
    let user = entries.iter().find(|x| x["role"] == "user").unwrap();
    assert_eq!(user["id"], first["userEntryId"]);
    assert_eq!(user["references"][0]["field"], json!("images"));
    let assistant = entries.iter().find(|x| x["role"] == "assistant").unwrap();
    assert_eq!(assistant["userEntryId"], first["userEntryId"]);

    // The job belongs to the account signed in at send time.
    let rt = e.state.store.get_job_runtime(first["localJobId"].as_str().unwrap()).unwrap().unwrap();
    assert_eq!(rt.owner_user_id.as_deref(), Some("usr_01JTESTTESTTESTTESTTESTTE1"));
    assert_eq!(rt.owner_server_url.as_deref(), Some("http://127.0.0.1:9"));
    assert_eq!(rt.user_entry_id.as_deref(), first["userEntryId"].as_str());
}

#[tokio::test]
async fn retry_download_waits_for_the_session_gate() {
    let e = env_with(true, false);
    let id = e.create_session().await;
    let (s, v) = e
        .json(e.req("POST", &format!("/api/sessions/{id}/send")).body(json!({ "prompt": "кот", "model": "gpt-image-2" })))
        .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let job_id = v["localJobId"].as_str().unwrap().to_string();

    // A session delete in progress holds the gate: the retry must wait for it.
    let gate = e.state.gate.clone().lock_owned().await;
    let e = Arc::new(e);
    let req = e.req("POST", &format!("/api/jobs/{job_id}/retry-download"));
    let e2 = e.clone();
    let pending = tokio::spawn(async move { e2.json(req).await });
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    assert!(!pending.is_finished(), "retry-download ran while the gate was held");
    drop(gate);
    let (s, v) = pending.await.unwrap();
    assert_eq!(s, StatusCode::CONFLICT);
    assert_eq!(code(&v), "job_state_conflict");
}
