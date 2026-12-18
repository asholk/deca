// Tests of cli/src/auth: SessionManager (session.json, session.lock, refresh, hand_over) and the
// loopback PKCE login flow. ServerApi is mocked; nothing here talks to a real server.
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use argolink::auth::{LoginError, LoginFlow, SessionManager, pkce_challenge, write_atomic};
use argolink::client::ServerApi;
use argolink::error::{ApiError, ErrorCode};
use argolink::wire::*;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

fn token_response(prefix: &str, n: usize, kind: &str, expires_in: u64) -> TokenResponse {
    serde_json::from_value(json!({
        "tokenType": "Bearer",
        "accessToken": format!("{prefix}-access-{n}-aaaaaaaaaaaaaaaaaaaa"),
        "expiresIn": expires_in,
        "refreshToken": format!("{prefix}-refresh-{n}"),
        "refreshExpiresAt": "2027-01-01T00:00:00.000Z",
        "sessionId": format!("sid_{prefix}"),
        "sessionKind": kind,
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
    }))
    .expect("TokenResponse")
}

fn api_error(code: ErrorCode) -> ApiError {
    ApiError::new(code, "test")
}

#[derive(Default)]
struct MockApi {
    refresh_calls: AtomicUsize,
    refresh_delay_ms: u64,
    /// When set, refresh fails with this code.
    refresh_error: Mutex<Option<ErrorCode>>,
    expires_in: u64,
    exchange_calls: AtomicUsize,
    exchanged: Mutex<Vec<(String, String)>>,
    device_calls: Mutex<Vec<(String, Value)>>,
    logouts: Mutex<Vec<String>>,
}

impl MockApi {
    fn new() -> MockApi {
        MockApi { expires_in: 3600, ..MockApi::default() }
    }
}

#[async_trait::async_trait]
impl ServerApi for MockApi {
    async fn token_exchange(&self, code: &str, verifier: &str) -> Result<TokenResponse, ApiError> {
        self.exchange_calls.fetch_add(1, Ordering::SeqCst);
        self.exchanged.lock().unwrap().push((code.to_string(), verifier.to_string()));
        Ok(token_response("cli", 0, "cli", 3600))
    }
    async fn refresh(&self, _refresh_token: &str) -> Result<TokenResponse, ApiError> {
        let n = self.refresh_calls.fetch_add(1, Ordering::SeqCst) + 1;
        if self.refresh_delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.refresh_delay_ms)).await;
        }
        if let Some(code) = *self.refresh_error.lock().unwrap() {
            return Err(api_error(code));
        }
        Ok(token_response("dev", n, "device", self.expires_in))
    }
    async fn logout(&self, refresh_token: &str) -> Result<(), ApiError> {
        self.logouts.lock().unwrap().push(refresh_token.to_string());
        Ok(())
    }
    async fn create_device_session(&self, access_token: &str, req: &DeviceRequest) -> Result<TokenResponse, ApiError> {
        self.device_calls.lock().unwrap().push((access_token.to_string(), serde_json::to_value(req).unwrap()));
        Ok(token_response("dev", 0, "device", self.expires_in))
    }
    async fn me(&self, _at: &str) -> Result<MeResponse, ApiError> {
        Err(ApiError::not_implemented("me"))
    }
    async fn catalog(&self, _at: &str, _etag: Option<&str>) -> Result<Option<CatalogResponse>, ApiError> {
        Err(ApiError::not_implemented("catalog"))
    }
    async fn quote(&self, _at: &str, _req: &QuoteRequest) -> Result<QuoteResponse, ApiError> {
        Err(ApiError::not_implemented("quote"))
    }
    async fn upload(&self, _at: &str, _b: Vec<u8>, _m: &str, _f: Option<&str>) -> Result<Upload, ApiError> {
        Err(ApiError::not_implemented("upload"))
    }
    async fn submit_job(&self, _at: &str, _r: &JobSubmitRequest, _k: &str) -> Result<(Job, bool), ApiError> {
        Err(ApiError::not_implemented("submit_job"))
    }
    async fn get_job(&self, _at: &str, _id: &str) -> Result<Job, ApiError> {
        Err(ApiError::not_implemented("get_job"))
    }
    async fn list_jobs(&self, _at: &str, _q: &JobListQuery) -> Result<JobListResponse, ApiError> {
        Err(ApiError::not_implemented("list_jobs"))
    }
    async fn cancel_job(&self, _at: &str, _id: &str) -> Result<Job, ApiError> {
        Err(ApiError::not_implemented("cancel_job"))
    }
    async fn cancel_by_key(&self, _at: &str, _r: &JobSubmitRequest, _k: &str) -> Result<Job, ApiError> {
        Err(ApiError::not_implemented("cancel_by_key"))
    }
    async fn download_asset(&self, _at: &str, _id: &str, _n: u32, _o: u64, _d: &mut tokio::fs::File) -> Result<u64, ApiError> {
        Err(ApiError::not_implemented("download_asset"))
    }
    async fn ack_job(&self, _at: &str, _id: &str) -> Result<AckResponse, ApiError> {
        Err(ApiError::not_implemented("ack_job"))
    }
    async fn usage(&self, _at: &str, _q: &UsageQuery) -> Result<UsageListResponse, ApiError> {
        Err(ApiError::not_implemented("usage"))
    }
}

/// Writes a session.json as an earlier run would have left it.
fn seed_session(dir: &std::path::Path, refresh_token: &str) {
    let s = json!({
        "serverUrl": "http://127.0.0.1:9",
        "refreshToken": refresh_token,
        "sessionId": "sid_dev",
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
        "savedAt": "2026-10-01T00:00:00.000Z",
        "sessionKind": "device",
    });
    std::fs::write(dir.join("session.json"), serde_json::to_vec(&s).unwrap()).unwrap();
}

fn read_session_json(dir: &std::path::Path) -> Value {
    serde_json::from_slice(&std::fs::read(dir.join("session.json")).unwrap()).unwrap()
}

fn status_json(s: &AuthStatus) -> Value {
    serde_json::to_value(s).unwrap()
}

// ---------- SessionManager ----------

#[tokio::test]
async fn single_flight_refresh_under_concurrency() {
    let dir = tempfile::tempdir().unwrap();
    seed_session(dir.path(), "old-refresh");
    let api = Arc::new(MockApi { refresh_delay_ms: 100, ..MockApi::new() });
    let mgr = Arc::new(SessionManager::load(dir.path(), api.clone()).unwrap());

    let mut tasks = Vec::new();
    for _ in 0..16 {
        let mgr = mgr.clone();
        tasks.push(tokio::spawn(async move { mgr.access_token(false).await.unwrap() }));
    }
    let mut tokens = Vec::new();
    for t in tasks {
        tokens.push(t.await.unwrap());
    }
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 1, "exactly one refresh for 16 callers");
    assert!(tokens.iter().all(|t| t == &tokens[0]));
    // The rotated refresh token is on disk.
    assert_eq!(read_session_json(dir.path())["refreshToken"], "dev-refresh-1");

    // A fresh token is cached; `force` refreshes again.
    assert_eq!(mgr.access_token(false).await.unwrap(), tokens[0]);
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 1);
    let forced = mgr.access_token(true).await.unwrap();
    assert_ne!(forced, tokens[0]);
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn invalid_grant_signs_out_and_notifies() {
    let dir = tempfile::tempdir().unwrap();
    seed_session(dir.path(), "revoked");
    let api = Arc::new(MockApi::new());
    *api.refresh_error.lock().unwrap() = Some(ErrorCode::InvalidGrant);
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();
    assert_eq!(status_json(&mgr.status().await)["signedIn"], true);
    let mut rx = mgr.subscribe();

    let err = mgr.access_token(false).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::NotSignedIn);
    assert_eq!(err.status, 409);

    let st = status_json(&mgr.status().await);
    assert_eq!(st["signedIn"], false);
    assert_eq!(st["lastError"]["code"], "invalid_grant");
    assert!(!dir.path().join("session.json").exists(), "session.json is deleted");

    let ev = tokio::time::timeout(Duration::from_secs(1), rx.recv()).await.expect("event").unwrap();
    assert_eq!(status_json(&ev)["signedIn"], false);

    // Later calls fail fast without touching the server.
    assert_eq!(mgr.access_token(false).await.unwrap_err().code, ErrorCode::NotSignedIn);
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn transient_refresh_error_keeps_session() {
    let dir = tempfile::tempdir().unwrap();
    seed_session(dir.path(), "rt");
    let api = Arc::new(MockApi::new());
    *api.refresh_error.lock().unwrap() = Some(ErrorCode::ServiceUnavailable);
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();
    assert_eq!(mgr.access_token(false).await.unwrap_err().code, ErrorCode::ServiceUnavailable);
    assert_eq!(status_json(&mgr.status().await)["signedIn"], true);
    assert!(dir.path().join("session.json").exists());
}

#[tokio::test]
async fn with_token_retries_once_on_401_with_a_refreshed_token() {
    let dir = tempfile::tempdir().unwrap();
    seed_session(dir.path(), "rt");
    let api = Arc::new(MockApi::new());
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();

    let seen = Mutex::new(Vec::<String>::new());
    let out = mgr
        .with_token(|tok| {
            let first = seen.lock().unwrap().is_empty();
            seen.lock().unwrap().push(tok);
            async move { if first { Err(api_error(ErrorCode::Unauthorized)) } else { Ok(42) } }
        })
        .await
        .unwrap();
    assert_eq!(out, 42);
    let seen = seen.into_inner().unwrap();
    assert_eq!(seen.len(), 2);
    assert_ne!(seen[0], seen[1], "the retry uses a newly refreshed token");
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 2);

    // A second 401 is returned, no endless loop.
    let err = mgr.with_token(|_| async { Err::<(), _>(api_error(ErrorCode::Unauthorized)) }).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::Unauthorized);
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 3);

    // Other errors are not retried.
    let calls = AtomicUsize::new(0);
    let err = mgr
        .with_token(|_| {
            calls.fetch_add(1, Ordering::SeqCst);
            async { Err::<(), _>(api_error(ErrorCode::InsufficientBalance)) }
        })
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::InsufficientBalance);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn concurrent_401s_cause_a_single_forced_refresh() {
    let dir = tempfile::tempdir().unwrap();
    seed_session(dir.path(), "rt");
    let api = Arc::new(MockApi { refresh_delay_ms: 50, ..MockApi::new() });
    let mgr = Arc::new(SessionManager::load(dir.path(), api.clone()).unwrap());
    let first = mgr.access_token(false).await.unwrap(); // refresh #1
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let mgr = mgr.clone();
        let first = first.clone();
        tasks.push(tokio::spawn(async move {
            // Every caller used `first`, got 401 and now asks for a replacement.
            mgr.with_token(|tok| {
                let stale = tok == first;
                async move { if stale { Err(api_error(ErrorCode::Unauthorized)) } else { Ok(tok) } }
            })
            .await
            .unwrap()
        }));
    }
    for t in tasks {
        let tok = t.await.unwrap();
        assert_ne!(tok, first);
    }
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 2, "initial refresh + one shared forced refresh");
}

#[tokio::test]
async fn hand_over_stores_device_session() {
    let dir = tempfile::tempdir().unwrap();
    let api = Arc::new(MockApi::new());
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();
    assert_eq!(status_json(&mgr.status().await)["signedIn"], false);
    assert_eq!(mgr.access_token(false).await.unwrap_err().code, ErrorCode::NotSignedIn);
    let mut rx = mgr.subscribe();

    let status = mgr.hand_over("http://127.0.0.1:9/", "plugin-user-access-token-0000", "0123456789abcdef").await.unwrap();
    let st = status_json(&status);
    assert_eq!(st["signedIn"], true);
    assert_eq!(st["serverUrl"], "http://127.0.0.1:9");
    assert_eq!(st["user"]["email"], "a@example.com");
    assert_eq!(st["sessionId"], "sid_dev");

    // The server was called with the plugin's token and this machine's id.
    {
        let calls = api.device_calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "plugin-user-access-token-0000");
        assert_eq!(calls[0].1["machineId"], "0123456789abcdef");
        assert!(calls[0].1["hostname"].as_str().is_some_and(|h| !h.is_empty()));
    }
    // The device pair (not the plugin's token) is what the manager uses and persists.
    let saved = read_session_json(dir.path());
    assert_eq!(saved["refreshToken"], "dev-refresh-0");
    assert_eq!(saved["sessionKind"], "device");
    assert_eq!(saved["serverUrl"], "http://127.0.0.1:9");
    assert_eq!(saved["user"]["name"], "Alice");
    assert_eq!(mgr.access_token(false).await.unwrap(), "dev-access-0-aaaaaaaaaaaaaaaaaaaa");
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 0);
    assert_eq!(status_json(&rx.recv().await.unwrap())["signedIn"], true);

    // A new process (manager) picks the session up from disk.
    drop(mgr);
    let again = SessionManager::load(dir.path(), api.clone()).unwrap();
    assert_eq!(status_json(&again.status().await)["signedIn"], true);
    again.access_token(false).await.unwrap();
    assert_eq!(api.refresh_calls.load(Ordering::SeqCst), 1);
    assert_eq!(read_session_json(dir.path())["refreshToken"], "dev-refresh-1");
}

#[tokio::test]
async fn hand_over_rejects_non_http_server_url() {
    let dir = tempfile::tempdir().unwrap();
    let api = Arc::new(MockApi::new());
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();
    let err = mgr.hand_over("file:///etc/passwd", "t", "0123456789abcdef").await.unwrap_err();
    assert_eq!(err.code, ErrorCode::BadRequest);
    assert!(api.device_calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn sign_out_logs_out_and_deletes_the_file() {
    let dir = tempfile::tempdir().unwrap();
    seed_session(dir.path(), "to-revoke");
    let api = Arc::new(MockApi::new());
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();
    let st = status_json(&mgr.sign_out().await);
    assert_eq!(st["signedIn"], false);
    assert_eq!(api.logouts.lock().unwrap().as_slice(), ["to-revoke"]);
    assert!(!dir.path().join("session.json").exists());
    assert_eq!(mgr.access_token(false).await.unwrap_err().code, ErrorCode::NotSignedIn);
}

#[tokio::test]
async fn session_lock_prevents_a_second_holder() {
    let dir = tempfile::tempdir().unwrap();
    let api = Arc::new(MockApi::new());
    let first = SessionManager::load(dir.path(), api.clone()).unwrap();
    assert!(dir.path().join("session.lock").exists());
    let second = SessionManager::load(dir.path(), api.clone());
    assert!(second.is_err(), "second holder must be refused while the first is alive");
    drop(first);
    SessionManager::load(dir.path(), api).expect("lock is released on drop");
}

#[test]
fn atomic_write_replaces_without_leftovers() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.json");
    write_atomic(&path, b"{\"v\":1}").unwrap();
    write_atomic(&path, b"{\"v\":2}").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"v\":2}");
    let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(names.len(), 1, "no temp files left: {names:?}");

    // Concurrent writers never expose a partial file.
    let path2 = path.clone();
    let writers: Vec<_> = (0..4)
        .map(|i| {
            let p = path2.clone();
            std::thread::spawn(move || {
                for _ in 0..25 {
                    write_atomic(&p, format!("{{\"writer\":{i},\"pad\":\"{}\"}}", "x".repeat(4096)).as_bytes()).unwrap();
                }
            })
        })
        .collect();
    for _ in 0..100 {
        if let Ok(bytes) = std::fs::read(&path) {
            serde_json::from_slice::<Value>(&bytes).expect("always a complete JSON document");
        }
    }
    for w in writers {
        w.join().unwrap();
    }
}

#[cfg(unix)]
#[test]
fn session_file_is_private_on_unix() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.json");
    write_atomic(&path, b"{}").unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
}

// ---------- loopback login ----------

/// Minimal HTTP client: returns (status, body).
async fn http_get(port: u16, target: impl Into<String>) -> (u16, String) {
    let target = target.into();
    let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
    let mut buf = Vec::new();
    s.read_to_end(&mut buf).await.unwrap();
    let text = String::from_utf8(buf).unwrap();
    let status = text.split_whitespace().nth(1).unwrap().parse().unwrap();
    let body = text.split("\r\n\r\n").nth(1).unwrap_or_default().to_string();
    (status, body)
}

fn query_of(url: &url::Url) -> std::collections::HashMap<String, String> {
    url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect()
}

#[tokio::test]
async fn login_flow_builds_start_url_and_exchanges_code() {
    let api = MockApi::new();
    let flow = LoginFlow::start("https://gw.example.com/").await.unwrap();
    let url = flow.auth_url().clone();
    let port = flow.port();
    assert_eq!(url.path(), "/auth/start");
    assert_eq!(url.host_str(), Some("gw.example.com"));
    let q = query_of(&url);
    assert_eq!(q["client"], "cli");
    assert_eq!(q["port"], port.to_string());
    assert!(q["state"].len() >= 16 && q["state"].len() <= 128);
    assert_eq!(q["challenge"].len(), 43);

    let state = q["state"].clone();
    let (result, (status, body)) = tokio::join!(
        flow.wait(&api, Duration::from_secs(10)),
        http_get(port, format!("/callback?code=THE_CODE&state={state}"))
    );
    result.expect("tokens");
    assert_eq!(status, 200);
    assert!(body.contains("Вход выполнен, можно закрыть вкладку"));

    // PKCE: the verifier sent to /auth/token hashes to the challenge from the start URL.
    let exchanged = api.exchanged.lock().unwrap().clone();
    assert_eq!(exchanged.len(), 1);
    assert_eq!(exchanged[0].0, "THE_CODE");
    assert!((43..=128).contains(&exchanged[0].1.len()));
    assert_eq!(pkce_challenge(&exchanged[0].1), q["challenge"]);
}

#[tokio::test]
async fn login_flow_rejects_state_mismatch_and_keeps_waiting() {
    let api = MockApi::new();
    let flow = LoginFlow::start("http://127.0.0.1:9").await.unwrap();
    let port = flow.port();
    let state = query_of(flow.auth_url())["state"].clone();

    let client = async {
        let (bad_status, bad_body) = http_get(port, "/callback?code=EVIL&state=wrong-state-value").await;
        assert_eq!(bad_status, 400);
        assert!(!bad_body.contains("Вход выполнен"));
        assert_eq!(http_get(port, "/callback?code=EVIL").await.0, 400, "missing state");
        assert_eq!(http_get(port, "/favicon.ico").await.0, 404);
        assert_eq!(api.exchange_calls.load(Ordering::SeqCst), 0, "nothing was exchanged for a bad state");
        // The genuine callback still works afterwards.
        http_get(port, format!("/callback?code=GOOD&state={state}")).await
    };
    let (result, (status, _)) = tokio::join!(flow.wait(&api, Duration::from_secs(10)), client);
    result.expect("tokens");
    assert_eq!(status, 200);
    let exchanged = api.exchanged.lock().unwrap().clone();
    assert_eq!(exchanged.len(), 1);
    assert_eq!(exchanged[0].0, "GOOD");
}

#[tokio::test]
async fn login_flow_reports_denied_and_exchange_failures() {
    let api = MockApi::new();
    let flow = LoginFlow::start("http://127.0.0.1:9").await.unwrap();
    let port = flow.port();
    let state = query_of(flow.auth_url())["state"].clone();
    let (result, (status, _)) =
        tokio::join!(flow.wait(&api, Duration::from_secs(10)), http_get(port, format!("/callback?error=access_denied&state={state}")));
    assert!(matches!(result, Err(LoginError::Denied(ref e)) if e == "access_denied"));
    assert_eq!(status, 400);
    assert_eq!(api.exchange_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn login_flow_times_out() {
    let api = MockApi::new();
    let flow = LoginFlow::start("http://127.0.0.1:9").await.unwrap();
    let started = std::time::Instant::now();
    let result = flow.wait(&api, Duration::from_millis(300)).await;
    assert!(matches!(result, Err(LoginError::Timeout)));
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[tokio::test]
async fn login_flow_ignores_idle_connections() {
    let api = MockApi::new();
    let flow = LoginFlow::start("http://127.0.0.1:9").await.unwrap();
    let port = flow.port();
    // A connection that never sends anything must not block the real callback forever.
    let _idle = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let state = query_of(flow.auth_url())["state"].clone();
    let client = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        http_get(port, format!("/callback?code=C&state={state}")).await
    };
    let (result, (status, _)) = tokio::join!(flow.wait(&api, Duration::from_secs(20)), client);
    result.expect("tokens");
    assert_eq!(status, 200);
}

#[tokio::test]
async fn standalone_login_turns_cli_session_into_device_session() {
    let dir = tempfile::tempdir().unwrap();
    let api = Arc::new(MockApi::new());
    let mgr = SessionManager::load(dir.path(), api.clone()).unwrap();
    let cli_tokens = api.token_exchange("c", "v").await.unwrap();
    let status = argolink::auth::complete_standalone_login(&mgr, api.as_ref(), "http://127.0.0.1:9", "0123456789abcdef", &cli_tokens)
        .await
        .unwrap();
    assert_eq!(status_json(&status)["signedIn"], true);
    assert_eq!(api.device_calls.lock().unwrap()[0].0, "cli-access-0-aaaaaaaaaaaaaaaaaaaa");
    assert_eq!(api.logouts.lock().unwrap().as_slice(), ["cli-refresh-0"], "temporary CLI session is revoked");
    assert_eq!(read_session_json(dir.path())["refreshToken"], "dev-refresh-0");
}

// ---------------------------------------------------------------- server switch

fn device_tokens(refresh: &str) -> Value {
    json!({
        "tokenType": "Bearer",
        "accessToken": format!("{refresh}-access-aaaaaaaaaaaaaaaaaaaa"),
        "expiresIn": 3600,
        "refreshToken": refresh,
        "refreshExpiresAt": "2027-01-01T00:00:00.000Z",
        "sessionId": "sid_01JTESTTESTTESTTESTTESTTE1",
        "sessionKind": "device",
        "user": { "id": "usr_01JTESTTESTTESTTESTTESTTE1", "email": "a@example.com", "name": "Alice" },
        "isAdmin": false,
    })
}

async fn gateway(refresh: &str) -> wiremock::MockServer {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, ResponseTemplate};
    let server = wiremock::MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/auth/device"))
        .respond_with(ResponseTemplate::new(200).set_body_json(device_tokens(refresh)))
        .mount(&server)
        .await;
    Mock::given(method("POST")).and(path("/auth/logout")).respond_with(ResponseTemplate::new(204)).mount(&server).await;
    server
}

async fn logout_bodies(server: &wiremock::MockServer) -> Vec<Value> {
    server
        .received_requests()
        .await
        .unwrap_or_default()
        .iter()
        .filter(|r| r.url.path() == "/auth/logout")
        .map(|r| serde_json::from_slice(&r.body).unwrap_or(Value::Null))
        .collect()
}

#[tokio::test]
async fn switching_servers_revokes_the_old_session_on_the_old_server() {
    use argolink::daemon::switch::SwitchApi;
    let a = gateway("refresh-from-a").await;
    let b = gateway("refresh-from-b").await;
    let dir = tempfile::tempdir().unwrap();
    let switch = Arc::new(SwitchApi::new(&a.uri(), "daemon/test".into()).unwrap());
    let api: Arc<dyn ServerApi> = switch.clone();
    let mgr = SessionManager::load(dir.path(), api).unwrap();
    mgr.hand_over(&a.uri(), "plugin-access-token-a-000000", "0123456789abcdef").await.unwrap();

    // The daemon points the shared client at B before the hand-over (same user, other server).
    switch.set(&b.uri()).unwrap();
    let st = mgr.hand_over(&b.uri(), "plugin-access-token-b-000000", "0123456789abcdef").await.unwrap();
    assert_eq!(status_json(&st)["serverUrl"], json!(b.uri()));

    let on_a = logout_bodies(&a).await;
    assert_eq!(on_a.len(), 1, "the session of A is revoked on A");
    assert_eq!(on_a[0]["refreshToken"], "refresh-from-a");
    assert!(logout_bodies(&b).await.is_empty(), "A's refresh token never goes to B");

    // Signing out revokes B's session on B.
    mgr.sign_out().await;
    let on_b = logout_bodies(&b).await;
    assert_eq!(on_b.len(), 1);
    assert_eq!(on_b[0]["refreshToken"], "refresh-from-b");
}
