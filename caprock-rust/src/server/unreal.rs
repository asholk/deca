//! Single read-only sampler for the local UI and agent clients.
use super::*;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::Instant;
use tokio::sync::watch;

type Sample = (Instant, Value);

fn observe(tx: watch::Sender<Sample>) -> std::io::Result<()> {
    let root = std::env::var_os("SystemRoot").ok_or(std::io::ErrorKind::NotFound)?;
    let mut command = Command::new(
        std::path::PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
    );
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("unreal.ps1"),
        ])
        .env("DECA_MONITOR_PARENT", std::process::id().to_string())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()?;
    if let Some(output) = child.stdout.take() {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(value) = serde_json::from_str::<Value>(&line) {
                tx.send_replace((Instant::now(), value));
            }
        }
    }
    child.wait()?;
    Ok(())
}

#[derive(Deserialize)]
pub(super) struct Options {
    wait: Option<bool>,
}

pub(super) async fn status(State(app): State<App>, Query(opts): Query<Options>) -> Reply {
    if !cfg!(windows) || app.access.phone {
        return Err(not_found());
    }
    static FEED: OnceLock<watch::Receiver<Sample>> = OnceLock::new();
    let mut rx = FEED
        .get_or_init(|| {
            let (tx, rx) = watch::channel((Instant::now(), Value::Null));
            std::thread::spawn(move || {
                loop {
                    let _ = observe(tx.clone());
                    tx.send_replace((Instant::now(), json!({"available":false})));
                    std::thread::sleep(Duration::from_secs(15));
                }
            });
            rx
        })
        .clone();
    let start = Instant::now();
    loop {
        let (stamp, value) = rx.borrow_and_update().clone();
        if stamp.elapsed() > Duration::from_secs(9) {
            return Ok(Json(json!({"available":false})));
        }
        let busy = value["builds"].as_array().is_some_and(|v| !v.is_empty());
        if !value.is_null()
            && (!busy || opts.wait != Some(true) || start.elapsed() >= Duration::from_secs(45))
        {
            return Ok(Json(value));
        }
        if !matches!(
            timeout(Duration::from_secs(9), rx.changed()).await,
            Ok(Ok(()))
        ) {
            return Ok(Json(json!({"available":false})));
        }
    }
}
