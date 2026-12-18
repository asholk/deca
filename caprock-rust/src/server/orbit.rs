use super::*;
use std::path::PathBuf;

fn home() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

#[derive(Deserialize)]
struct Profile {
    port: u16,
    token: String,
}

async fn call(method: Method, route: &str, data: Option<Value>) -> Option<Value> {
    let bytes = tokio::fs::read(home()?.join(".argolink/config.json"))
        .await
        .ok()?;
    let cfg: Profile = serde_json::from_slice(&bytes).ok()?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let mut req = client
        .request(method, format!("http://127.0.0.1:{}/api/{route}", cfg.port))
        .bearer_auth(cfg.token);
    if let Some(data) = data {
        req = req.json(&data);
    }
    let res = req.send().await.ok()?;
    if !res.status().is_success() {
        return None;
    }
    if res.status() == StatusCode::NO_CONTENT {
        return Some(Value::Null);
    }
    res.json().await.ok()
}

fn summary(auth: Option<Value>, fal: Option<Value>, folder: String) -> Value {
    let a = auth.unwrap_or_default();
    let f = fal.unwrap_or_default();
    json!({"signedIn":a["signedIn"].as_bool(),"account":a["user"]["name"].as_str().filter(|v|!v.is_empty()).or(a["user"]["email"].as_str()),
        "configured":f["configured"].as_bool(),"environment":f["source"]=="env","folder":folder})
}
pub(super) async fn status(State(app): State<App>) -> Response {
    if app.access.phone {
        return StatusCode::FORBIDDEN.into_response();
    }
    let (a, f) = tokio::join!(
        call(Method::GET, "auth", None),
        call(Method::GET, "fal", None)
    );
    let folder = if let Some(h) = home() {
        tokio::fs::read_to_string(h.join(".argolink/tripo-folder"))
            .await
            .unwrap_or_default()
    } else {
        String::new()
    };
    Json(summary(a, f, folder)).into_response()
}

// Codex owns the OAuth callback and credentials. Do not replace an existing
// registration with a different endpoint, or enable a disabled one.
pub(super) async fn studio_login(State(app): State<App>, request: Request) -> Reply {
    if !cfg!(windows) || app.access.phone || !request.headers().contains_key(header::ORIGIN) {
        return Err(not_found());
    }
    let data: Value = body(request).await?;
    if data != json!({}) {
        return Err(Failure::bad("Unexpected sign-in options"));
    }
    let system = std::env::var_os("SystemRoot").ok_or_else(not_found)?;
    let folder = home().ok_or_else(not_found)?;
    let mut cmd = std::process::Command::new(
        PathBuf::from(system).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x00000010);
    }
    let mut child = cmd
        .current_dir(folder)
        .args(["-NoProfile", "-Command", include_str!("studio_login.ps1")])
        .spawn()
        .map_err(|_| Failure::bad("Could not start Codex sign-in"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(Json(json!({"opened":true})))
}

pub(super) async fn studio(State(app): State<App>) -> Response {
    if app.access.phone {
        return StatusCode::FORBIDDEN.into_response();
    }
    let result=tokio::task::spawn_blocking(||->Option<Value>{
        use std::process::{Command,Stdio};
        let root=home()?;
        let mut cmd=Command::new(root.join(".local/bin").join(format!("orbit{}",std::env::consts::EXE_SUFFIX)));
        crate::with_cli_links(&mut cmd);
        #[cfg(windows)]
        {use std::os::windows::process::CommandExt;cmd.creation_flags(0x08000000);}
        let out=cmd.current_dir(root).args(["tripo","studio","status"]).stdin(Stdio::null()).stderr(Stdio::null()).output().ok()?;
        if !out.status.success(){return None}
        let v:Value=serde_json::from_slice(&out.stdout).ok()?;
        Some(json!({"connected":v["connected"].as_bool()?,"tools":v["tools"].as_u64()?,"needsLogin":v["auth"]=="notLoggedIn"}))
    }).await.ok().flatten();
    Json(result.unwrap_or(json!({"connected":null}))).into_response()
}

fn media_command(serve: bool, server: &str) -> Option<()> {
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(
        home()?
            .join(".local/bin")
            .join(format!("orbit-media{}", std::env::consts::EXE_SUFFIX)),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(if serve { 0x00000010 } else { 0x08000000 });
    }
    if serve {
        cmd.args(["serve", "--bind", "127.0.0.1"])
            .current_dir(home()?);
    } else {
        cmd.arg("login")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if !server.is_empty() {
            let url = Url::parse(server).ok()?;
            if url.scheme() != "https"
                || url.host_str().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return None;
            }
            cmd.args(["--server", url.as_str()]);
        }
    }
    let mut child = cmd.spawn().ok()?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Some(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    action: String,
    #[serde(default)]
    value: String,
}
pub(super) async fn change(State(app): State<App>, Json(data): Json<Change>) -> Response {
    if app.access.phone {
        return StatusCode::FORBIDDEN.into_response();
    }
    let value = data.value.trim();
    let ok = match data.action.as_str() {
        "login" => {
            if value.is_empty() {
                let saved = if let Some(root) = home() {
                    tokio::fs::read(root.join(".argolink/config.json"))
                        .await
                        .ok()
                        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                        .is_some_and(|cfg| cfg["serverUrl"].as_str().is_some_and(|s| !s.is_empty()))
                } else {
                    false
                };
                saved && media_command(false, value).is_some()
            } else {
                media_command(false, value).is_some()
            }
        }
        "start" if cfg!(windows) && value.is_empty() => {
            if call(Method::GET, "auth", None).await.is_some() {
                true
            } else if media_command(true, "").is_some() {
                timeout(Duration::from_secs(10), async {
                    loop {
                        tokio::time::sleep(Duration::from_millis(250)).await;
                        if call(Method::GET, "auth", None).await.is_some() {
                            break;
                        }
                    }
                })
                .await
                .is_ok()
            } else {
                false
            }
        }
        "logout" => call(Method::DELETE, "auth", None).await.is_some(),
        "save-key" | "remove-key" => {
            let active = call(Method::GET, "fal", None).await;
            if !active.is_some_and(|s| s["source"] != "env" && s["configured"].is_boolean()) {
                false
            } else if data.action == "remove-key" {
                call(Method::DELETE, "fal/key", None).await.is_some()
            } else {
                !value.is_empty()
                    && value.len() < 4096
                    && call(Method::PUT, "fal/key", Some(json!({"key":value})))
                        .await
                        .is_some()
            }
        }
        "folder" => {
            let path = std::path::Path::new(value);
            let valid = value.is_empty()
                || (path.is_absolute()
                    && !value.starts_with(['\\', '/'])
                    && tokio::fs::metadata(path).await.is_ok_and(|m| m.is_dir()));
            if let Some(h) = home() {
                valid
                    && tokio::fs::write(h.join(".argolink/tripo-folder"), value)
                        .await
                        .is_ok()
            } else {
                false
            }
        }
        _ => false,
    };
    if ok {
        Json(json!({"ok":true})).into_response()
    } else {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"Orbit Media"})),
        )
            .into_response()
    }
}
pub(super) async fn personal_telegram(State(app): State<App>, method: Method) -> Response {
    if app.access.phone {
        return StatusCode::FORBIDDEN.into_response();
    }
    let connect = method == Method::POST;
    let result = tokio::task::spawn_blocking(move || -> Option<Value> {
        use std::process::{Command, Stdio};
        let root = home()?;
        let mut cmd = Command::new(
            root.join(".local/bin")
                .join(format!("orbit{}", std::env::consts::EXE_SUFFIX)),
        );
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let out = cmd
            .current_dir(root)
            .args(["telegram", if connect { "connect" } else { "status" }])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        if connect {
            return Some(json!({"opened":true}));
        }
        let v: Value = serde_json::from_slice(&out.stdout).ok()?;
        Some(json!({"connected":v["connected"].as_bool()?}))
    })
    .await
    .ok()
    .flatten();
    Json(result.unwrap_or(json!({"connected":null}))).into_response()
}

// Only the main desktop webview can approve an exact Telegram operation.
static APPROVAL: std::sync::Mutex<Option<(String, std::time::Instant)>> =
    std::sync::Mutex::new(None);

#[cfg(windows)]
pub(crate) fn approve_telegram(key: &str) {
    if key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()) {
        *APPROVAL.lock().unwrap() = Some((key.into(), std::time::Instant::now()));
    }
}

fn take_approval(key: &str) -> bool {
    let mut slot = APPROVAL.lock().unwrap();
    if slot
        .as_ref()
        .is_some_and(|(k, at)| k == key && at.elapsed().as_secs() < 30)
    {
        slot.take();
        return true;
    }
    false
}

// A request borrows the entire pipe pair. On cancellation, timeout or a bad
// frame, discard the process so a late reply cannot reach the next caller.
struct TelegramProcess(std::process::Child);

impl Drop for TelegramProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
    }
}

struct TelegramWorker {
    process: TelegramProcess,
    input: std::process::ChildStdin,
    output: std::io::BufReader<std::process::ChildStdout>,
}

impl TelegramWorker {
    fn start(script: &str) -> Option<Self> {
        use std::process::{Command, Stdio};
        let root = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Orbit");
        let mut cmd = Command::new(root.join("telegram-venv/Scripts/python.exe"));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut process = TelegramProcess(
            cmd.current_dir(root)
                .args(["-I", "-c", script, "--worker"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?,
        );
        Some(Self {
            input: process.0.stdin.take()?,
            output: std::io::BufReader::new(process.0.stdout.take()?),
            process,
        })
    }

    async fn request(
        slot: &mut Option<Self>,
        request: String,
        script: &'static str,
    ) -> Option<Value> {
        let Self {
            process,
            mut input,
            mut output,
        } = if let Some(mut worker) = slot.take()
            && matches!(worker.process.0.try_wait(), Ok(None))
        {
            worker
        } else {
            tokio::task::spawn_blocking(move || Self::start(script))
                .await
                .ok()??
        };

        // Never retry a submitted request. The operation may have succeeded
        // even if the child exits before writing its response.
        let (input, output, reply) = tokio::task::spawn_blocking(move || {
            use std::io::Write;
            writeln!(input, "{request}").ok()?;
            input.flush().ok()?;
            let reply = telegram_reply(&mut output)?;
            Some((input, output, reply))
        })
        .await
        .ok()??;
        *slot = Some(Self {
            process,
            input,
            output,
        });
        Some(reply)
    }
}

fn telegram_reply(output: impl std::io::BufRead) -> Option<Value> {
    use std::io::BufRead;
    let mut line = Vec::new();
    output
        .take(64 * 1024 * 1024)
        .read_until(b'\n', &mut line)
        .ok()?;
    if !line.ends_with(b"\n") {
        return None;
    }
    serde_json::from_slice(&line).ok().filter(Value::is_object)
}

fn local_preview(req: &Value) -> bool {
    if req["action"] == "tree" {
        return req["cacheOnly"] == true && req.get("approval").is_none();
    }
    matches!(req["action"].as_str(), Some("create" | "manage"))
        && req.get("approval").is_none()
        && req["livePreview"] != true
}

fn valid_bot_batch(chats: &Value) -> bool {
    chats.as_array().is_some_and(|ids| {
        (1..=12).contains(&ids.len())
            && ids.iter().all(|value| {
                value.as_str().is_some_and(|id| {
                    id.parse::<i64>()
                        .is_ok_and(|n| n < 0 && n.to_string() == id)
                })
            })
    })
}

pub(super) async fn telegram_tree(State(app): State<App>, Json(req): Json<Value>) -> Response {
    if app.access.phone || !cfg!(windows) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(key) = req.get("approval")
        && !key.as_str().is_some_and(take_approval)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let chat = req["chat"].as_str().unwrap_or_default();
    let valid = match req["action"].as_str() {
        Some("tree" | "account") => true,
        Some("create") => req["title"]
            .as_str()
            .is_some_and(|t| (1..=128).contains(&t.trim().chars().count())),
        Some("manage") => chat.parse::<i64>().is_ok_and(|v| v != 0),
        Some("alfred-status") if req.get("chats").is_some() => {
            req.get("chat").is_none() && valid_bot_batch(&req["chats"])
        }
        Some("topics" | "bind" | "alfred-status" | "alfred-add" | "alfred-rights") => {
            chat.parse::<i64>().is_ok_and(|v| v < 0)
        }
        _ => false,
    };
    let request = req.to_string();
    if !valid || request.len() > 2048 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    Json(telegram_request(&req, request).await).into_response()
}

pub(super) async fn topic_is_open(chat: &str, thread: i32) -> bool {
    let req = json!({"action":"topics", "chat":chat});
    let result = telegram_request(&req, req.to_string()).await;
    result["topics"].as_array().is_some_and(|topics| {
        topics
            .iter()
            .any(|topic| topic["thread"] == thread && topic["closed"] == false)
    })
}

async fn telegram_request(req: &Value, request: String) -> Value {
    type WorkerSlot = tokio::sync::Mutex<Option<TelegramWorker>>;
    static NETWORK: WorkerSlot = WorkerSlot::const_new(None);
    static PREVIEW: WorkerSlot = WorkerSlot::const_new(None);
    const SCRIPT: &str = include_str!("telegram_tree.py");
    // Cached confirmation prompts must remain responsive during a network refresh.
    if matches!(req["action"].as_str(), Some("account" | "tree"))
        && let Ok(mut slot) = PREVIEW.try_lock()
        && slot.is_none()
    {
        tokio::spawn(async move {
            let _ = timeout(
                Duration::from_secs(15),
                TelegramWorker::request(&mut slot, r#"{"action":"warm"}"#.into(), SCRIPT),
            )
            .await;
        });
    }
    let worker = if local_preview(req) {
        &PREVIEW
    } else {
        &NETWORK
    };
    // Leave room for Python's longest operation (240s) within the webview's 300s deadline.
    let result = if let Ok(mut slot) = timeout(Duration::from_secs(30), worker.lock()).await {
        timeout(
            Duration::from_secs(255),
            TelegramWorker::request(&mut slot, request, SCRIPT),
        )
        .await
        .ok()
        .flatten()
    } else {
        None
    };
    result.unwrap_or(json!({"error":"unavailable"}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn orbit_filters_secrets() {
        let state = summary(
            Some(json!({"signedIn":true,"sessionId":"secret","user":{"name":"Artist"}})),
            Some(json!({"source":"env","configured":true,"hint":"secret"})),
            String::new(),
        );
        assert_eq!(state["account"], "Artist");
        assert_eq!(state["environment"], true);
        assert!(!state.to_string().contains("secret"));
        assert!(summary(None, None, String::new())["configured"].is_null());
    }

    #[test]
    fn telegram_batches_only_accept_bounded_group_ids() {
        assert!(valid_bot_batch(&json!(["-5", "-100123"])));
        for value in [
            json!([]),
            json!(["1"]),
            json!(["-01"]),
            json!([-5]),
            json!(vec!["-5"; 13]),
        ] {
            assert!(!valid_bot_batch(&value));
        }
    }

    #[test]
    fn telegram_requires_a_complete_object_per_line() {
        let mut output = &b"{\"topic\":1}\r\n{\"topic\":2}\n"[..];
        assert_eq!(telegram_reply(&mut output), Some(json!({"topic":1})));
        assert_eq!(telegram_reply(&mut output), Some(json!({"topic":2})));
        assert_eq!(telegram_reply(&mut output), None);
        assert_eq!(telegram_reply(&b"{}"[..]), None);
        assert_eq!(telegram_reply(&b"null\n"[..]), None);
        assert_eq!(telegram_reply(&b"bad\n"[..]), None);
    }

    #[test]
    fn telegram_approved_and_live_requests_use_the_network_worker() {
        for action in ["create", "manage"] {
            assert!(local_preview(&json!({"action":action})));
            assert!(!local_preview(&json!({"action":action,"approval":"key"})));
            assert!(!local_preview(&json!({"action":action,"livePreview":true})));
        }
        assert!(!local_preview(&json!({"action":"bind"})));
        assert!(local_preview(&json!({"action":"tree","cacheOnly":true})));
        assert!(!local_preview(&json!({"action":"tree","refresh":true})));
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires the local Orbit Telegram Python interpreter"]
    async fn telegram_embedded_worker_accepts_warmup_on_windows() {
        let mut worker = None;
        for _ in 0..2 {
            let reply = TelegramWorker::request(
                &mut worker,
                r#"{"action":"warm"}"#.into(),
                include_str!("telegram_tree.py"),
            );
            assert_eq!(
                timeout(Duration::from_secs(15), reply).await.unwrap(),
                Some(json!({"ok":true}))
            );
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires the local Orbit Telegram Python interpreter"]
    async fn telegram_worker_reuses_pipes_and_discards_failed_requests() {
        const ECHO: &str = r#"
import json, sys
assert sys.argv[1:] == ["--worker"]
for count, line in enumerate(sys.stdin.buffer, 1):
    request = json.loads(line)
    if request.get("close"):
        break
    print(json.dumps(dict(count=count, request=request)), flush=True)
"#;
        let mut worker = None;
        for count in 1..=2 {
            let request = json!({"title":"Hello\n🌍","index":count});
            let response = TelegramWorker::request(&mut worker, request.to_string(), ECHO).await;
            assert_eq!(response, Some(json!({"count":count,"request":request})));
        }
        let closed = TelegramWorker::request(&mut worker, json!({"close":true}).to_string(), ECHO);
        assert_eq!(closed.await, None);
        assert!(worker.is_none());
        let next = TelegramWorker::request(&mut worker, "{}".into(), ECHO).await;
        assert_eq!(next, Some(json!({"count":1,"request":{}})));
    }
}
