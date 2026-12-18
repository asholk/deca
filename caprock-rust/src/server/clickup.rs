//! Optional local desktop reader for the owner's existing ClickUp relay.
use super::*;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Instant;

#[derive(Default)]
struct Feed {
    items: Vec<Value>,
    checked: Option<Instant>,
    offline: bool,
}

#[derive(Deserialize)]
struct Profile {
    destination: String,
}

fn valid_destination(host: &str) -> bool {
    host.as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && host.len() < 255
        && host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"@._-".contains(&c))
}

enum Operation {
    Inbox(u64),
    Reply(Value),
    Destination(Option<Value>),
}

fn run(destination: &str, operation: Operation) -> Option<Value> {
    if !valid_destination(destination) {
        return None;
    }
    let mut ssh = Command::new(
        std::path::PathBuf::from(std::env::var_os("SystemRoot")?).join(r"System32\OpenSSH\ssh.exe"),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        ssh.creation_flags(0x08000000);
    }
    let mut child = ssh
        .args([
            "-T",
            "-oBatchMode=yes",
            "-oStrictHostKeyChecking=yes",
            "-oConnectTimeout=8",
            "-oClearAllForwardings=yes",
            "-oForwardAgent=no",
            "-oServerAliveInterval=10",
            "-oServerAliveCountMax=2",
            destination,
            "timeout",
            "45",
            "python3",
            "-B",
            "-",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let (source, function, payload) = match operation {
        Operation::Inbox(after) => (include_str!("clickup_reader.py"), "inbox", json!(after)),
        Operation::Reply(data) => (include_str!("clickup_reader.py"), "send", data),
        Operation::Destination(data) => (
            include_str!("clickup_destination.py"),
            "destination",
            json!(data),
        ),
    };
    let mut script = source.to_owned();
    {
        // Only hex digits enter the input literal. No user text in shell arguments.
        use std::fmt::Write as _;
        write!(
            &mut script,
            "\nprint(json.dumps({function}(json.loads(bytes.fromhex('"
        )
        .ok()?;
        for byte in payload.to_string().bytes() {
            write!(&mut script, "{byte:02x}").ok()?;
        }
        script.push_str("')))))\n");
    }
    let written = child.stdin.take()?.write_all(script.as_bytes());
    let out = child.wait_with_output().ok()?;
    if written.is_err() || !out.status.success() {
        return None;
    }
    serde_json::from_slice(&out.stdout).ok()
}

impl Feed {
    fn merge(&mut self, fresh: Vec<Value>) {
        self.items.extend(fresh);
        self.items
            .retain(|v| v["id"].as_u64().is_some() && v["text"].is_string());
        self.items
            .sort_by_key(|v| std::cmp::Reverse(v["id"].as_u64()));
        self.items.dedup_by_key(|v| v["id"].as_u64());
        self.items.truncate(100);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReplyRequest {
    id: u64,
    token: String,
    text: String,
}

pub(super) async fn reply(State(app): State<App>, request: Request) -> Reply {
    if !cfg!(windows) || app.access.phone || !request.headers().contains_key(header::ORIGIN) {
        return Err(not_found());
    }
    let input: ReplyRequest = body(request).await?;
    if input.id == 0
        || input.text.trim().is_empty()
        || input.text.chars().count() > 4000
        || input.token.len() != 64
        || !input.token.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(Failure::bad("Invalid reply"));
    }
    let profile = profile().await.ok_or_else(not_found)?;
    let payload = json!({"id":input.id,"token":input.token,"text":input.text});
    let result =
        tokio::task::spawn_blocking(move || run(&profile.destination, Operation::Reply(payload)))
            .await
            .ok()
            .flatten()
            .ok_or_else(|| Failure::new(StatusCode::BAD_GATEWAY, "Delivery unconfirmed"))?;
    Ok(Json(result))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct TopicChange {
    chat: String,
    previous: i32,
    thread: i32,
}

impl TopicChange {
    fn valid(&self) -> bool {
        self.thread > 1
            && self.previous > 1
            && self
                .chat
                .parse::<i64>()
                .is_ok_and(|id| id < 0 && id.to_string() == self.chat)
    }
}

pub(super) async fn destination(State(app): State<App>, request: Request) -> Reply {
    if app.access.phone || !cfg!(windows) {
        return Err(not_found());
    }
    let profile = profile().await.ok_or_else(not_found)?;
    let change = if request.method() == Method::POST {
        if !request.headers().contains_key(header::ORIGIN) {
            return Err(not_found());
        }
        let next: TopicChange = body(request).await?;
        if !next.valid() {
            return Err(Failure::bad("Invalid topic"));
        }
        if !timeout(
            Duration::from_secs(14),
            orbit::topic_is_open(&next.chat, next.thread),
        )
        .await
        .unwrap_or(false)
        {
            return Err(Failure::bad("Topic unavailable"));
        }
        Some(json!(next))
    } else {
        None
    };
    let result = tokio::task::spawn_blocking(move || {
        run(&profile.destination, Operation::Destination(change))
    })
    .await
    .ok()
    .flatten()
    .ok_or_else(|| Failure::new(StatusCode::BAD_GATEWAY, "ClickUp relay unavailable"))?;
    if result["conflict"] == true {
        return Err(Failure::new(
            StatusCode::CONFLICT,
            "Refresh the ClickUp destination",
        ));
    }
    Ok(Json(result))
}

async fn profile() -> Option<Profile> {
    let dir = std::env::var_os("LOCALAPPDATA")?;
    let path = std::path::PathBuf::from(dir)
        .join("Caprock Rust")
        .join("clickup.json");
    serde_json::from_slice(&tokio::fs::read(path).await.ok()?).ok()
}

pub(super) async fn notifications(State(app): State<App>) -> Reply {
    if app.access.phone || !cfg!(windows) {
        return Err(not_found());
    }
    let Some(profile) = profile().await else {
        return Ok(Json(json!({"configured":false})));
    };
    static CACHE: OnceLock<tokio::sync::Mutex<Feed>> = OnceLock::new();
    let mut cache = CACHE.get_or_init(Default::default).lock().await;
    if cache
        .checked
        .is_none_or(|t| t.elapsed() >= Duration::from_secs(25))
    {
        let after = cache
            .items
            .first()
            .and_then(|v| v["id"].as_u64())
            .unwrap_or_default();
        let data = tokio::task::spawn_blocking(move || {
            run(&profile.destination, Operation::Inbox(after))
                .and_then(|v| serde_json::from_value::<Vec<Value>>(v).ok())
        })
        .await
        .ok()
        .flatten();
        cache.offline = data.is_none();
        if let Some(rows) = data {
            cache.merge(rows);
        }
        cache.checked = Some(Instant::now());
    }
    Ok(Json(
        json!({"configured":true,"offline":cache.offline,"items":cache.items}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clickup_feed_is_bounded_and_deduplicated() {
        let mut feed = Feed::default();
        feed.merge(
            (1..=104)
                .map(|id| json!({"id":id, "text":"Message"}))
                .collect(),
        );
        feed.merge(vec![
            json!({"id":104,"text":"Message"}),
            json!({"id":"invalid"}),
        ]);
        assert_eq!(feed.items.len(), 100);
        assert_eq!(feed.items[0]["id"], 104);
        assert_eq!(feed.items[99]["id"], 5);
        assert!(!valid_destination("-oOption"));
        assert!(!valid_destination("x y"));
        assert!(valid_destination("reader@relay.example"));
    }
}
