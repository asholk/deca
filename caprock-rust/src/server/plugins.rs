//! Local prerequisite checks. Only the compiled-in installers can start a process.
use super::*;
use std::{
    env,
    path::{Path as FilePath, PathBuf},
    process::{Command, Stdio},
    time::Instant,
};

fn directory(var: &str) -> Option<PathBuf> {
    env::var_os(var)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

fn system_tool(relative: &str) -> Option<PathBuf> {
    directory("SystemRoot")
        .map(|p| p.join("System32").join(relative))
        .filter(|p| p.is_file())
}

fn powershell() -> Option<PathBuf> {
    system_tool("WindowsPowerShell/v1.0/powershell.exe")
}

fn winget() -> Option<PathBuf> {
    // App Installer publishes a Windows app execution alias, not a regular PE file.
    directory("LOCALAPPDATA")
        .map(|p| p.join("Microsoft/WindowsApps/winget.exe"))
        .filter(|p| p.symlink_metadata().is_ok_and(|m| !m.is_dir()))
}

fn voice_ready(base: &FilePath) -> bool {
    let dir = base.join("plugins/voice");
    ["tinyasr.wasm", "en-ru-uk.tzf.gz", "silero_vad.onnx.gz"]
        .iter()
        .all(|name| {
            dir.join(name)
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() > 0)
        })
}

fn cli_installed(catalog: &Value, id: &str) -> bool {
    if catalog["agents"].as_array().is_some_and(|rows| {
        rows.iter()
            .any(|entry| entry["id"] == id && entry["installed"] == true)
    }) {
        return true;
    }
    // The running daemon can still have the PATH from before WinGet installed the CLI.
    let links = directory("LOCALAPPDATA").map(|dir| dir.join("Microsoft/WinGet/Links"));
    let path = env::var_os("PATH").unwrap_or_default();
    links
        .into_iter()
        .chain(env::split_paths(&path))
        .filter(|p| p.is_absolute())
        .any(|p| {
            p.join(format!("{id}{}", env::consts::EXE_SUFFIX)).is_file()
                || (cfg!(windows) && p.join(format!("{id}.cmd")).is_file())
        })
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Installer {
    Daemon,
    Orbit,
    Argolink,
    Telegram,
    Voice,
    Codex,
    Claude,
}

impl Installer {
    fn id(self) -> &'static str {
        match self {
            Self::Daemon => "daemon",
            Self::Orbit => "orbit",
            Self::Argolink => "argolink",
            Self::Telegram => "telegram",
            Self::Voice => "voice",
            Self::Codex => "codex",
            Self::Claude => "claude",
        }
    }

    fn command(self, base: &FilePath) -> Option<Command> {
        if !cfg!(windows) {
            return None;
        }
        match self {
            Self::Daemon | Self::Orbit | Self::Argolink | Self::Telegram => {
                let local = directory("LOCALAPPDATA")?;
                // The old setup treated unknown flags as "reinstall". Never
                // pass a component request to that version or a portable copy.
                if base != local.join("Programs/DECA") {
                    return None;
                }
                let setup = local.join("DECA/Installer/DECA-Setup-v2.exe");
                if !setup.is_file() {
                    return None;
                }
                let mut cmd = Command::new(setup);
                cmd.current_dir(base)
                    .args(["--component", self.id(), "--quiet"]);
                Some(cmd)
            }
            Self::Voice => {
                let mut cmd = Command::new(powershell()?);
                // Keep the install location out of the PowerShell source, even for
                // a portable copy of DECA in a directory with quotes or spaces.
                cmd.env("DECA_VOICE_APP", base).args([
                    "-NoProfile", "-NonInteractive", "-Command",
                    concat!(
                        "$PSDefaultParameterValues['Invoke-WebRequest:UseBasicParsing']=$true\n& {\n",
                        include_str!("../../install-voice.ps1"),
                        "\n} -AppDirectory $env:DECA_VOICE_APP"
                    ),
                ]);
                Some(cmd)
            }
            Self::Codex | Self::Claude => {
                let mut cmd = Command::new(winget()?);
                cmd.args(self.winget_args()?);
                Some(cmd)
            }
        }
    }

    fn winget_args(self) -> Option<[&'static str; 11]> {
        let package = match self {
            Self::Codex => "OpenAI.Codex",
            Self::Claude => "Anthropic.ClaudeCode",
            _ => return None,
        };
        Some([
            "install",
            "--id",
            package,
            "--exact",
            "--source",
            "winget",
            "--scope",
            "user",
            "--no-upgrade",
            "--disable-interactivity",
            "--silent",
        ])
    }
}

fn inventory(daemon: &Daemon, catalog: &Value, base: &FilePath) -> Vec<Value> {
    let home = directory(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    let orbit = |file: &str| {
        home.as_ref().is_some_and(|p| {
            p.join(".local/bin")
                .join(format!("{file}{}", env::consts::EXE_SUFFIX))
                .is_file()
        })
    };
    let local = |file: &str| directory("LOCALAPPDATA").is_some_and(|p| p.join(file).is_file());
    let mut plugins = Vec::new();
    let mut add = |id: &str, installed: bool, url: Option<&str>, installer: Option<Installer>| {
        let can_install = !installed && installer.and_then(|i| i.command(base)).is_some();
        let mut row = json!({"id":id, "installed":installed, "canInstall":can_install});
        if let Some(url) = url {
            row["url"] = json!(url);
        }
        plugins.push(row);
    };
    let managed = daemon.managed_dir().is_some()
        && env::var_os("DECA_DAEMON_BIN").is_none()
        && env::var_os("CAPROCK_RUST_DAEMON_BIN").is_none();
    add(
        "daemon",
        catalog["agents"].is_array()
            || daemon
                .managed_dir()
                .is_some_and(|dir| crate::lifecycle::daemon_executable(dir).is_ok()),
        None,
        managed.then_some(Installer::Daemon),
    );
    add("voice", voice_ready(base), None, Some(Installer::Voice));
    for (id, url, installer) in [
        (
            "codex",
            "https://developers.openai.com/codex/cli/",
            Some(Installer::Codex),
        ),
        (
            "claude",
            "https://code.claude.com/docs/en/setup",
            Some(Installer::Claude),
        ),
        (
            "gemini",
            "https://github.com/google-gemini/gemini-cli",
            None,
        ),
        ("opencode", "https://opencode.ai/docs/", None),
    ] {
        add(id, cli_installed(catalog, id), Some(url), installer);
    }
    add(
        "agy",
        local("agy/bin/agy.exe"),
        Some("https://antigravity.google/docs/getting-started/"),
        None,
    );
    add("orbit", orbit("orbit"), None, Some(Installer::Orbit));
    add(
        "argolink",
        orbit("orbit-media"),
        None,
        Some(Installer::Argolink),
    );
    add(
        "telegram",
        local("Orbit/telegram-venv/Scripts/python.exe")
            && local("Orbit/telegram_client.py")
            && local("Orbit/login_window.py"),
        None,
        Some(Installer::Telegram),
    );
    add(
        "ssh",
        system_tool("OpenSSH/ssh.exe").is_some(),
        Some(
            "https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse",
        ),
        None,
    );
    add(
        "powershell",
        powershell().is_some(),
        Some(
            "https://learn.microsoft.com/en-us/powershell/scripting/windows-powershell/install/installing-windows-powershell",
        ),
        None,
    );
    plugins
}

async fn inspect(app: App) -> Result<(PathBuf, Vec<Value>), Failure> {
    let catalog = timeout(
        Duration::from_secs(3),
        app.daemon.call(
            Method::GET,
            "/v1/agents/catalog",
            &[],
            None,
            Credentials::Owner,
        ),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_default();
    tokio::task::spawn_blocking(move || {
        let mut base = env::current_exe().map_err(|_| not_found())?;
        base.pop();
        let plugins = inventory(&app.daemon, &catalog, &base);
        Ok((base, plugins))
    })
    .await
    .map_err(|_| not_found())?
}

pub(super) async fn status(State(app): State<App>) -> Reply {
    if app.access.phone {
        return Err(not_found());
    }
    let (_, plugins) = inspect(app).await?;
    Ok(Json(json!({"plugins":plugins})))
}

fn run(mut cmd: Command) -> Result<(), Failure> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let error = || {
        Failure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Installation failed. Check the setup instructions.",
        )
    };
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| error())?;
    let start = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|_| error())? {
            return if status.success() {
                Ok(())
            } else {
                Err(error())
            };
        }
        if start.elapsed() >= Duration::from_secs(240) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Failure::new(
                StatusCode::GATEWAY_TIMEOUT,
                "Installation timed out.",
            ));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Install {
    id: Installer,
}

pub(super) async fn install(State(app): State<App>, request: Request) -> Reply {
    if app.access.phone {
        return Err(not_found());
    }
    let Install { id } = body(request).await?;
    let (base, plugins) = inspect(app.clone()).await?;
    let installed = |rows: &[Value]| {
        rows.iter()
            .any(|p| p["id"] == id.id() && p["installed"] == true)
    };
    if !installed(&plugins) {
        if !plugins
            .iter()
            .any(|p| p["id"] == id.id() && p["canInstall"] == true)
        {
            return Err(Failure::bad("Installer unavailable."));
        }
        let cmd = id
            .command(&base)
            .ok_or_else(|| Failure::bad("Installer unavailable."))?;
        // Keep the lock in the worker if a client disconnects mid-download.
        static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let guard = BUSY
            .try_lock()
            .map_err(|_| Failure::new(StatusCode::CONFLICT, "Installation already in progress."))?;
        tokio::task::spawn_blocking(move || {
            let _guard = guard;
            run(cmd)
        })
        .await
        .map_err(|_| {
            Failure::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Could not run installer.",
            )
        })??;
        if !installed(&inspect(app).await?.1) {
            return Err(Failure::bad(
                "Installation could not be verified. Restart DECA and check again.",
            ));
        }
    }
    Ok(Json(json!({"ok":true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_fixed_user_packages_can_be_installed() {
        for (id, package) in [
            ("codex", "OpenAI.Codex"),
            ("claude", "Anthropic.ClaudeCode"),
        ] {
            let request: Install = serde_json::from_value(json!({"id":id})).unwrap();
            let args = request.id.winget_args().unwrap();
            assert_eq!(
                args[..8],
                [
                    "install", "--id", package, "--exact", "--source", "winget", "--scope", "user"
                ]
            );
            assert!(args.contains(&"--no-upgrade"));
            assert!(args.contains(&"--disable-interactivity"));
        }
        assert!(Installer::Voice.winget_args().is_none());
        for invalid in [
            json!({"id":"codex --override"}),
            json!({"id":"daemon", "path":"C:/another/path"}),
            json!({"id":"orbit-core"}),
            json!({"id":"telegram", "args":["--test"]}),
            json!({"id":"voice", "path":"C:/another/path"}),
            json!({"id":"claude", "command":"run"}),
        ] {
            assert!(serde_json::from_value::<Install>(invalid).is_err());
        }
    }

    #[test]
    fn bundled_components_are_fixed_and_unavailable_in_portable_copies() {
        for id in ["daemon", "orbit", "argolink", "telegram"] {
            let request: Install = serde_json::from_value(json!({"id":id})).unwrap();
            assert_eq!(request.id.id(), id);
            assert!(request.id.winget_args().is_none());
            assert!(request.id.command(FilePath::new(".")).is_none());
        }
    }

    #[test]
    fn voice_requires_all_three_nonempty_worker_assets() {
        let root = env::temp_dir().join(format!("deca-plugins-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let dir = root.join("plugins/voice");
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["tinyasr.wasm", "en-ru-uk.tzf.gz", "silero_vad.onnx.gz"] {
            std::fs::write(dir.join(name), []).unwrap();
            assert!(!voice_ready(&root));
            std::fs::write(dir.join(name), b"fixture").unwrap();
        }
        assert!(voice_ready(&root));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn local_inventory_only_returns_known_status_and_setup_urls() {
        let daemon = Daemon::fixture("127.0.0.1:1".parse().unwrap());
        let catalog = json!({"agents":[
            {"id":"claude", "installed":true, "secret":"hidden"},
            {"id":"custom:extra", "installed":true, "url":"https://untrusted.invalid"}
        ]});
        let rows = inventory(&daemon, &catalog, FilePath::new("."));
        assert!(
            rows.iter()
                .any(|r| r["id"] == "daemon" && r["installed"] == true)
        );
        assert!(
            rows.iter()
                .any(|r| r["id"] == "claude" && r["installed"] == true && r["canInstall"] == false)
        );
        for row in rows {
            assert!(row["installed"].is_boolean() && row["canInstall"].is_boolean());
            assert!(
                row["url"]
                    .as_str()
                    .is_none_or(|url| url.starts_with("https://"))
            );
            assert!(row.get("secret").is_none());
            assert_ne!(row["id"], "custom:extra");
            if row["canInstall"] == true {
                assert!(matches!(
                    row["id"].as_str(),
                    Some("voice" | "codex" | "claude")
                ));
            }
        }
    }

    #[tokio::test]
    async fn phone_cannot_list_or_invoke_installers() {
        let app = App {
            daemon: Daemon::fixture("127.0.0.1:1".parse().unwrap()),
            access: Access::phone("https://phone.example").unwrap(),
            lifecycle: Arc::default(),
        };
        assert_eq!(
            status(State(app.clone())).await.unwrap_err().0,
            StatusCode::NOT_FOUND
        );
        let request = Request::post("/api/plugins").body(Body::empty()).unwrap();
        assert_eq!(
            install(State(app), request).await.unwrap_err().0,
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn desktop_api_rejects_forwarded_requests_and_install_arguments() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let routes = app(Daemon::fixture(address), Access::owner(address.port())).route(
            "/v1/agents/catalog",
            get(|| async { Json(json!({"agents":[]})) }),
        );
        tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let endpoint = format!("http://{address}/api/plugins");
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let request = || {
            client
                .post(&endpoint)
                .header("x-caprock-rust", "1")
                .json(&json!({"id":"voice", "args":["--test"]}))
        };
        assert_eq!(
            request()
                .header("via", "proxy")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            request().send().await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
        let list = client
            .get(&endpoint)
            .header("x-caprock-rust", "1")
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert!(
            list["plugins"]
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["id"] == "voice")
        );
    }
}
