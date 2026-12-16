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

fn read(destination: &str, after: u64) -> Option<Vec<Value>> {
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
            &after.to_string(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let written = child
        .stdin
        .take()?
        .write_all(include_bytes!("clickup_reader.py"));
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

pub(super) async fn notifications(State(app): State<App>) -> Reply {
    if app.access.phone || !cfg!(windows) {
        return Err(not_found());
    }
    let Some(dir) = std::env::var_os("LOCALAPPDATA") else {
        return Err(not_found());
    };
    let path = std::path::PathBuf::from(dir)
        .join("Caprock Rust")
        .join("clickup.json");
    let Some(profile) = tokio::fs::read(path)
        .await
        .ok()
        .and_then(|b| serde_json::from_slice::<Profile>(&b).ok())
    else {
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
        let data = tokio::task::spawn_blocking(move || read(&profile.destination, after))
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
