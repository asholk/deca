use std::{
    env, io,
    path::{Path, PathBuf},
    process::{Command, Output},
    time::Duration,
};

use axum::http::StatusCode;
use serde::Serialize;
use tokio::{sync::Mutex, task::spawn_blocking, time::sleep};

use crate::daemon::{Daemon, Failure};

#[derive(Default)]
pub struct Lifecycle(Mutex<()>);

#[derive(Debug, PartialEq, Serialize)]
pub struct Autostart {
    available: bool,
    enabled: bool,
}

impl Lifecycle {
    pub async fn start(&self, daemon: &Daemon) -> Result<(), Failure> {
        let Some(dir) = daemon.managed_dir() else {
            return Ok(());
        };
        let _guard = self.0.lock().await;
        start(daemon, dir).await
    }

    pub async fn autostart(
        &self,
        daemon: &Daemon,
        enable: Option<bool>,
    ) -> Result<Autostart, Failure> {
        let Some(dir) = daemon.managed_dir() else {
            if enable.is_some() {
                return Err(Failure::bad(
                    "Autostart is unavailable for this daemon connection.",
                ));
            }
            return Ok(Autostart {
                available: false,
                enabled: false,
            });
        };
        let _guard = self.0.lock().await;
        let exe = daemon_executable(dir)?;
        let run = |args| run_daemon(exe.clone(), dir.to_owned(), args);
        let before = service_state(&run(&["service", "status"]).await?)?;
        let Some(enabled) = enable else {
            return Ok(before);
        };
        if !before.available {
            return Err(Failure::bad(
                "Daemon autostart is unavailable on this system.",
            ));
        }
        if before.enabled == enabled {
            return Ok(before);
        }
        run(if enabled {
            &["service", "install"]
        } else {
            &["service", "uninstall"]
        })
        .await?;
        let after = service_state(&run(&["service", "status"]).await?)?;
        if after.enabled != enabled {
            return Err(lifecycle_error(
                "The OS service manager did not apply the autostart setting.",
            ));
        }
        Ok(after)
    }
}

async fn start(daemon: &Daemon, dir: &Path) -> Result<(), Failure> {
    if daemon.healthy().await {
        return Ok(());
    }
    let exe = daemon_executable(dir)?;
    let started = run_daemon(exe, dir.to_owned(), &["up", "--no-open", "--no-hooks"]).await;
    // Another DECA window or the login entry may have acquired the daemon lock
    // first. Wait for its health check and leave that process in charge.
    for _ in 0..16 {
        if daemon.healthy().await {
            return Ok(());
        }
        sleep(Duration::from_millis(250)).await;
    }
    started?;
    Err(lifecycle_error(
        "The DECA daemon started but did not answer its health check.",
    ))
}

pub(crate) fn daemon_executable(dir: &Path) -> Result<PathBuf, Failure> {
    if let Some(path) =
        env::var_os("DECA_DAEMON_BIN").or_else(|| env::var_os("CAPROCK_RUST_DAEMON_BIN"))
    {
        let path = PathBuf::from(path);
        return if path.is_absolute() && path.is_file() {
            Ok(path)
        } else {
            Err(lifecycle_error(
                "The daemon override must name an existing absolute executable path.",
            ))
        };
    }
    let name = format!("deca-daemon{}", env::consts::EXE_SUFFIX);
    let installed = env::var_os("LOCALAPPDATA").map(|path| PathBuf::from(path).join("DECA"));
    let standard = crate::daemon::standard_config_dir().map(|path| path.join("bin"));
    let beside = env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_owned));
    let on_path = env::var_os("PATH").unwrap_or_default();
    // Keep legacy profile and desktop binaries ahead of the optional Orbit
    // installation. Fresh installs need to work before a PATH refresh.
    let orbit = env::var_os("USERPROFILE")
        .filter(|_| cfg!(windows))
        .map(|path| PathBuf::from(path).join(".local/bin/orbit-core.exe"));
    [Some(dir.join("bin")), standard, installed, beside]
        .into_iter()
        .flatten()
        .map(|path| path.join(&name))
        .chain(orbit)
        .chain(env::split_paths(&on_path).map(|path| path.join(&name)))
        .filter(|path| path.is_absolute())
        .find(|path| path.is_file())
        .ok_or_else(|| {
            lifecycle_error("Install Orbit Core or set DECA_DAEMON_BIN to the daemon executable.")
        })
}

async fn run_daemon(
    exe: PathBuf,
    dir: PathBuf,
    args: &'static [&'static str],
) -> Result<String, Failure> {
    let output = spawn_blocking(move || {
        let mut command = Command::new(exe);
        crate::with_cli_links(&mut command);
        command.args(args).env("DECA_DATA_DIR", dir);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        command.output()
    })
    .await
    .map_err(|error| lifecycle_error(error.to_string()))?;
    cli_output(output)
}

fn cli_output(output: io::Result<Output>) -> Result<String, Failure> {
    let output =
        output.map_err(|error| lifecycle_error(format!("Could not run deca-daemon: {error}")))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if output.status.success() {
        return Ok(stdout.into_owned());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail = if stderr.trim().is_empty() {
        stdout.trim()
    } else {
        stderr.trim()
    };
    Err(lifecycle_error(if detail.is_empty() {
        format!("deca-daemon exited with {}.", output.status)
    } else {
        detail.chars().take(500).collect()
    }))
}

fn service_state(output: &str) -> Result<Autostart, Failure> {
    let field = |key| {
        output
            .lines()
            .find_map(|line| line.strip_prefix(key).map(str::trim))
    };
    match (field("autostart:"), field("registered:")) {
        (Some("unsupported on this platform"), _) => Ok(Autostart {
            available: false,
            enabled: false,
        }),
        (Some(_), Some("true")) => Ok(Autostart {
            available: true,
            enabled: true,
        }),
        (Some(_), Some("false")) => Ok(Autostart {
            available: true,
            enabled: false,
        }),
        _ => Err(lifecycle_error(
            "deca-daemon did not report its autostart registration.",
        )),
    }
}

fn lifecycle_error(message: impl Into<String>) -> Failure {
    Failure::new(StatusCode::SERVICE_UNAVAILABLE, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autostart_follows_the_service_registration() {
        let enabled = |output| service_state(output).unwrap().enabled;
        assert!(enabled(
            "autostart:  installed (file differs)\r\nregistered: true\r\n"
        ));
        assert!(!enabled(
            "autostart:  installed (systemd user unit)\nregistered: false\n"
        ));
        assert!(
            !service_state("autostart: unsupported on this platform\n")
                .unwrap()
                .available
        );
        assert!(service_state("daemon: running\n").is_err());
    }
}
