use super::*;
use futures_util::{SinkExt, StreamExt};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

#[test]
fn alfred_uses_the_local_route_or_latest_accepted_direct_turn() {
    let mut routes = json!({"alfred_turns": {
        "past": {"session":"past", "requested":1, "accepted":true},
        "direct": {"session":"current", "requested":2, "accepted":true},
        "child": {"session":"child", "requested":3, "accepted":true, "parent_request":"direct"},
        "pending": {"session":"unconfirmed", "requested":4}
    }});
    let resolve = |value: &Value| local_alfred(&serde_json::to_vec(value).unwrap());
    assert_eq!(resolve(&routes).as_deref(), Some("current"));
    routes["alfred_session"] = json!({"machine":"remote", "session":"other"});
    assert_eq!(resolve(&routes), None);
    routes["alfred_session"]["machine"] = json!("local");
    assert_eq!(resolve(&routes).as_deref(), Some("other"));
    assert_eq!(local_alfred(b"invalid"), None);
}

type Requests = Arc<Mutex<Vec<(Method, String, Value)>>>;

async fn fixture(State(log): State<Requests>, request: Request) -> Response {
    let remote = request.headers().contains_key("via");
    let token = request.headers().get(DEVICE).cloned();
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let query = request.uri().query().unwrap_or_default().to_owned();
    if path == "/v1/sessions/local/artifact" && query == "path=clip.mp4" {
        assert_eq!(request.headers()[header::RANGE], "bytes=0-3");
        return (
            StatusCode::PARTIAL_CONTENT,
            [
                (header::CONTENT_TYPE, "video/mp4"),
                (header::CONTENT_RANGE, "bytes 0-3/7"),
            ],
            "clip",
        )
            .into_response();
    }
    let body = to_bytes(request.into_body(), 65536).await.unwrap();
    let data: Value = serde_json::from_slice(&body).unwrap_or_default();
    log.lock()
        .unwrap()
        .push((method.clone(), path.clone(), data.clone()));
    let value = match (method, path.as_str()) {
        (_, "/v1/pair/me") if !remote => json!({ "role": "owner" }),
        (_, "/v1/pair/me") if token.as_ref().is_some_and(|token| token == "fixture-phone") => {
            json!({ "role": "viewer" })
        }
        (_, "/v1/pair/me") => return StatusCode::UNAUTHORIZED.into_response(),
        (Method::POST, "/v1/pair") if remote => json!({ "token": "fixture-phone" }),
        (Method::GET, "/v1/machines") if !remote && query == "check=1" => {
            json!({ "machines": [{ "id": "test-pc", "name": "Fixture", "status": "online", "checked": true }] })
        }
        (Method::GET, "/v1/machines") if !remote => {
            json!({ "machines": [{ "id": "test-pc", "name": "Fixture", "status": "online" }] })
        }
        (Method::GET, "/v1/sessions") if !remote && query == "active=true&machines=all" => json!({
            "sessions": [
                { "agent": "claude", "status": "active", "activity": { "health": "working" } },
                { "agent": "codex", "status": "active", "activity": { "health": "waiting-on-you" } },
                { "agent": "claude", "status": "active", "activity": { "health": "working" }, "detached": true },
                { "agent": "codex", "status": "idle", "activity": { "health": "done" } },
                { "agent": "codex", "status": "active", "activity": { "health": "working" }, "machine": "test-pc" }
            ],
            "machines": [{"id": "test-pc", "status": "online", "count": 1}, {"id": "other", "status": "timeout"}]
        }),
        (Method::GET, "/v1/sessions")
            if remote
                && token.as_ref().is_some_and(|token| token == "fixture-phone")
                && query == "active=true" =>
        {
            json!([{ "agent": "codex", "status": "active", "activity": { "health": "working" } }])
        }
        (Method::POST, "/v1/machines") if !remote => {
            json!({ "id": "test-pc", "name": "Fixture", "status": "pending" })
        }
        (Method::GET, "/v1/m/test-pc/v1/sessions/test-session/permission-mode") => {
            json!({"mode":"plan"})
        }
        (Method::POST, "/v1/subscriptions") | (Method::PATCH, "/v1/subscriptions/abc123ef") => {
            json!({"id":"abc123ef","dir":"private","login_command":"private"})
        }
        (Method::GET, "/v1/m/test-pc/v1/subscriptions" | "/v1/subscriptions") => {
            json!({"agents":[{"agent":"codex","subscriptions":[{"id":"default","label":"Primary","account":"sample","signed_in":true,"windows":[{"window":"five_hour","used_percentage":28,"resets_at":1880000000,"other":"private"},{"window":"unrelated"}],"dir":"private","login_command":"private"}]}]})
        }
        (Method::GET, "/v1/m/test-pc/v1/projects") => {
            json!({ "projects": [{ "id": 8, "name": "Fixture", "root": "D:/fixture" }] })
        }
        (Method::POST, "/v1/m/test-pc/v1/projects") => {
            json!({ "project": { "id": 8, "name": "Fixture", "root": data["path"] } })
        }
        (Method::POST, "/v1/m/test-pc/v1/agents") => {
            json!({ "session_id": "test-session", "cwd": data["cwd"] })
        }
        (Method::POST, "/v1/agents") if remote => return StatusCode::FORBIDDEN.into_response(),
        (Method::POST, "/v1/agents") => {
            return (
                StatusCode::CONFLICT,
                Json(json!({ "error": "Consent needed", "code": "bypass_consent" })),
            )
                .into_response();
        }
        (Method::GET, "/v1/m/test-pc/v1/sessions/test-session/events")
            if query == "after=41&limit=1" =>
        {
            json!([{ "id": 42, "kind": "tool.post", "payload": { "tool_response": "complete", "tool_input": "private" } }])
        }
        (Method::GET, "/v1/m/test-pc/v1/sessions/test-session/events")
            if query.contains("limit=240") =>
        {
            json!([{"id": 3, "agent_id":"kid"}, {"id": 4, "agent_id":"other"}, {"id": 5}])
        }
        (Method::GET, "/v1/m/test-pc/v1/sessions/test-session/events") => {
            json!([{ "id": 1, "kind": "turn.assistant", "payload": { "text": "Hello." } }])
        }
        (Method::POST, "/v1/m/test-pc/v1/agents/test-session/queue") => json!({ "sent": true }),
        (Method::GET, "/v1/agents/external/term") => return StatusCode::CONFLICT.into_response(),
        (_, "/v1/settings") => json!({ "memory": true, "license_key": "fixture-private" }),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    Json(value).into_response()
}

async fn fixture_term(upgrade: WebSocketUpgrade) -> Response {
    upgrade
        .protocols([TERM_PROTOCOL])
        .on_upgrade(|mut socket| async move {
            socket
                .send(Message::Text(
                    r#"{"hello":{"v":2,"reset":true,"offset":5,"ack":0}}"#.into(),
                ))
                .await
                .unwrap();
            let frame = [5u64.to_be_bytes().as_slice(), b"hello"].concat();
            socket.send(Message::Binary(frame.into())).await.unwrap();
            if let Some(Ok(message)) = socket.recv().await {
                socket.send(message).await.unwrap();
            }
        })
}

async fn fixture_server() -> (Daemon, Requests) {
    let log = Requests::default();
    let routes = Router::new()
        .route(
            "/v1/m/test-pc/v1/agents/test-session/term",
            get(fixture_term),
        )
        .fallback(fixture)
        .with_state(log.clone());
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = socket.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(socket, routes).await.unwrap() });
    (Daemon::fixture(address), log)
}

async fn fixture_workspace(daemon: Daemon, access: Option<Access>) -> String {
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = socket.local_addr().unwrap();
    let routes = app(
        daemon,
        access.unwrap_or_else(|| Access::owner(address.port())),
    );
    tokio::spawn(async move { axum::serve(socket, routes).await.unwrap() });
    format!("http://{address}")
}

#[tokio::test]
async fn previews_require_local_media_requests_and_forward_video_ranges() {
    let (daemon, _) = fixture_server().await;
    let owner = fixture_workspace(daemon, None).await;
    let url = format!("{owner}/preview/local?path=clip.mp4");
    let client = reqwest::Client::new();
    assert_eq!(
        client.get(&url).send().await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    for dest in ["image", "video"] {
        let response = client
            .get(&url)
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-dest", dest)
            .header(header::RANGE, "bytes=0-3")
            .send()
            .await
            .unwrap();
        if dest == "image" {
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        } else {
            assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 0-3/7");
            assert_eq!(response.text().await.unwrap(), "clip");
        }
    }
}

#[tokio::test]
async fn overview_counts_normalized_activity_and_keeps_offline_computers_visible() {
    let (daemon, _) = fixture_server().await;
    let owner = fixture_workspace(daemon.clone(), None).await;
    let client = reqwest::Client::new();
    let get_json = |path| {
        let request = client
            .get(format!("{owner}/api/{path}"))
            .header("x-caprock-rust", "1");
        async move {
            request
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap()
                .json::<Value>()
                .await
                .unwrap()
        }
    };
    let overview = get_json("overview").await;
    assert_eq!(overview["working"], 2);
    assert_eq!(overview["total"], 4);
    assert_eq!(overview["partial"], true);
    assert_eq!(overview["machines"][1]["status"], "timeout");
    assert_eq!(
        get_json("check-machines").await["machines"][0]["checked"],
        true
    );
    assert_eq!(get_json("autostart").await["available"], false);

    let phone = fixture_workspace(
        daemon,
        Some(Access::phone("https://fixture.example").unwrap()),
    )
    .await;
    let get_phone = |path| {
        client
            .get(format!("{phone}/api/{path}"))
            .header("host", "fixture.example")
            .header("x-caprock-rust", "1")
            .header(DEVICE, "fixture-phone")
    };
    let overview = get_phone("overview")
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(
        overview,
        json!({"working": 1, "total": 1, "partial": false, "machines": []})
    );
    assert_eq!(
        get_phone("check-machines").send().await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        get_phone("autostart").send().await.unwrap().status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn linked_computer_launch_chat_and_terminal() {
    let (daemon, log) = fixture_server().await;
    let base = fixture_workspace(daemon, None).await;
    let client = reqwest::Client::new();
    let request = |method, path: &str| {
        client
            .request(method, format!("{base}/api/{path}"))
            .header("x-caprock-rust", "1")
    };
    let get_json = |path| request(Method::GET, path).send();
    let new_pc = request(Method::POST, "machines")
        .json(&json!({"link":"fixture-link"}))
        .send()
        .await
        .unwrap();
    assert_eq!(new_pc.json::<Value>().await.unwrap()["status"], "pending");
    let child = get_json("target/test-pc/sessions/test-session/subagents/kid/events")
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(child["events"], json!([{"id":3,"agent_id":"kid"}]));
    let result = get_json("target/test-pc/sessions/test-session/task-result?event=42")
        .await
        .unwrap();
    assert_eq!(
        result.json::<Value>().await.unwrap(),
        json!({"output":"complete"})
    );
    for (path, status) in [
        (
            "target/test-pc/sessions/test-session/subagents/kid/task-result?event=42",
            StatusCode::NOT_FOUND,
        ),
        (
            "target/test-pc/sessions/test-session/task-result?event=0",
            StatusCode::BAD_REQUEST,
        ),
        (
            "target/test-pc/sessions/test-session/task-result?event=44",
            StatusCode::NOT_FOUND,
        ),
    ] {
        assert_eq!(get_json(path).await.unwrap().status(), status);
    }
    let projects = get_json("target/test-pc/projects")
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(projects["projects"][0]["id"], 8);
    request(Method::POST, "target/test-pc/projects")
        .json(&json!({"path":"D:/fixture"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let create = json!({"create":{"parent":"D:/fixture","name":"Example","git_init":true}});
    request(Method::POST, "target/test-pc/projects")
        .json(&create)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let policy = get_json("target/test-pc/sessions/test-session/permission-mode")
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(policy["mode"], "plan");
    let subscriptions = get_json("target/test-pc/subscriptions")
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(subscriptions["accounts"][0]["account"], "sample");
    let windows = subscriptions["accounts"][0]["windows"].as_array().unwrap();
    assert_eq!(windows.len(), 1);
    assert_eq!(windows[0]["used_percentage"], 28);
    assert_eq!(windows[0]["resets_at"], 1880000000);
    assert!(!subscriptions.to_string().contains("private"));
    let local = get_json("target/local/sign-ins")
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(local["accounts"][0]["login_command"], "private");
    assert!(local["accounts"][0].get("dir").is_none());
    assert_eq!(
        get_json("target/test-pc/sign-ins").await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    for (method, path, data) in [
        (
            Method::POST,
            "target/local/sign-ins",
            json!({"agent":"codex","label":"Work"}),
        ),
        (
            Method::PATCH,
            "target/local/sign-ins/abc123ef",
            json!({"agent":"codex"}),
        ),
    ] {
        let response = request(method, path).json(&data).send().await.unwrap();
        assert_eq!(
            response.json::<Value>().await.unwrap(),
            json!({"id":"abc123ef"})
        );
    }
    let invalid = request(Method::POST, "target/local/sign-ins")
        .json(&json!({"agent":"codex","label":"Work","login_command":"invalid"}))
        .send()
        .await
        .unwrap();
    assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
    assert!(
        log.lock()
            .unwrap()
            .iter()
            .any(|(method, path, data)| method == Method::PATCH
                && path == "/v1/subscriptions/abc123ef"
                && data["make_default"] == true)
    );
    let setup = json!({"backend":"kimi","cwd":"D:/fixture","model":"kimi-k3[1m]","effort":"high","permission_mode":"plan"});
    let spawn = request(Method::POST, "target/test-pc/launch")
        .json(&setup)
        .send()
        .await
        .unwrap();
    assert_eq!(
        spawn.json::<Value>().await.unwrap()["session_id"],
        "test-session"
    );
    let selected = request(Method::POST, "target/test-pc/launch")
        .json(&json!({"backend":"codex","cwd":"D:/fixture","subscription":"abc123ef","permission_mode":"plan"}))
        .send().await.unwrap();
    assert_eq!(selected.status(), StatusCode::OK);
    assert!(
        log.lock()
            .unwrap()
            .iter()
            .any(|(_, path, data)| path == "/v1/m/test-pc/v1/agents"
                && data["agent"] == "codex"
                && data["subscription"] == "abc123ef")
    );
    let transcript = get_json("target/test-pc/sessions/test-session/events")
        .await
        .unwrap();
    assert_eq!(
        transcript.json::<Value>().await.unwrap()[0]["payload"]["text"],
        "Hello."
    );
    request(Method::POST, "target/test-pc/sessions/test-session/message")
        .json(&json!({"text":"Fixture message"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let settings = get_json("settings")
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(settings["memory"], true);
    assert!(settings.get("license_key").is_none());
    let external = get_json("target/local/sessions/external/terminal")
        .await
        .unwrap();
    assert_eq!(external.status(), StatusCode::CONFLICT);

    let mut request = format!(
        "{}/socket/test-pc/test-session?client=abc",
        base.replace("http", "ws")
    )
    .into_client_request()
    .unwrap();
    request
        .headers_mut()
        .insert(header::ORIGIN, HeaderValue::from_str(&base).unwrap());
    request.headers_mut().insert(
        header::SEC_WEBSOCKET_PROTOCOL,
        HeaderValue::from_static(TERM_PROTOCOL),
    );
    let (mut socket, _) = connect_async(request).await.unwrap();
    assert!(
        socket
            .next()
            .await
            .unwrap()
            .unwrap()
            .to_text()
            .unwrap()
            .contains("\"hello\"")
    );
    let data = socket.next().await.unwrap().unwrap().into_data();
    assert_eq!(&data[8..], b"hello");
    socket
        .send(wire::Message::Binary(vec![0, 0, 0, 1, b'a'].into()))
        .await
        .unwrap();
    assert_eq!(
        socket.next().await.unwrap().unwrap().into_data().as_ref(),
        &[0, 0, 0, 1, b'a']
    );

    let log = log.lock().unwrap();
    assert!(
        log.iter()
            .any(|(_, path, value)| path.ends_with("/projects") && *value == create)
    );
    let (_, _, launch) = log
        .iter()
        .find(|(_, path, _)| path == "/v1/m/test-pc/v1/agents")
        .unwrap();
    assert_eq!(
        launch,
        &json!({
            "agent":"claude","subscription":"kimi","cwd":"D:/fixture",
            "model":"kimi-k3[1m]","effort":"high","permission_mode":"plan"
        })
    );
    assert!(
        log.iter()
            .any(|(_, path, value)| path.ends_with("/queue") && value["text"] == "Fixture message")
    );
}

#[tokio::test]
async fn browser_boundary_and_paired_role_are_enforced() {
    let (daemon, log) = fixture_server().await;
    let owner = fixture_workspace(daemon.clone(), None).await;
    let phone = fixture_workspace(
        daemon,
        Some(Access::phone("https://fixture.example").unwrap()),
    )
    .await;
    let client = reqwest::Client::new();
    let owner_url = format!("{owner}/api/target/local/launch");
    let spawn = json!({"backend":"claude","cwd":"D:/fixture","subagent_model":"haiku","permission_mode":"bypassPermissions"});
    for (name, value) in [
        ("origin", "https://wrong.example"),
        ("x-forwarded-for", "198.51.100.1"),
        ("host", "wrong.example"),
    ] {
        let response = client
            .post(&owner_url)
            .header("x-caprock-rust", "1")
            .header(name, value)
            .json(&spawn)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    assert!(log.lock().unwrap().is_empty());
    let response = client
        .post(&owner_url)
        .header("x-caprock-rust", "1")
        .json(&spawn)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response.json::<Value>().await.unwrap()["code"],
        "bypass_consent"
    );
    let api = |method, path: &str| {
        client
            .request(method, format!("{phone}/api/{path}"))
            .header("host", "fixture.example")
            .header("origin", "https://fixture.example")
            .header("x-caprock-rust", "1")
    };
    let unpaired = api(Method::GET, "connection")
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(unpaired["role"], "unpaired");
    let pairing = api(Method::POST, "pair")
        .json(&json!({"code":"PAIR","name":"iPhone"}))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(pairing["token"], "fixture-phone");
    let token = pairing["token"].as_str().unwrap();
    let paired = api(Method::GET, "connection")
        .header(DEVICE, token)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(paired["role"], "viewer");
    let subs = api(Method::GET, "target/local/subscriptions")
        .header(DEVICE, token)
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(subs["accounts"], json!([]));
    for method in [Method::GET, Method::POST, Method::PATCH] {
        let denied = api(method, "target/local/sign-ins")
            .header(DEVICE, token)
            .send()
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    }
    let denied = api(Method::POST, "target/local/launch")
        .header(DEVICE, token)
        .json(&spawn)
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    for method in [Method::GET, Method::PUT] {
        let denied = api(method, "desktop-startup")
            .header(DEVICE, token)
            .send()
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::NOT_FOUND);
    }
    let denied = api(Method::GET, "target/test-pc/projects")
        .header(DEVICE, token)
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let denied = api(Method::POST, "target/local/bypass-consent")
        .header(DEVICE, token)
        .json(&json!({"accepted":true}))
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), StatusCode::NOT_FOUND);
}
