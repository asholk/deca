use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};

use axum::http::{HeaderMap, HeaderValue, StatusCode};
use reqwest::{Client, Method, Url, redirect};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const DEVICE: &str = "x-caprock-device";
pub const VIA: &str = "caprock-rust-paired";
pub const TERM_PROTOCOL: &str = "caprock.term.v2";

#[derive(Clone)]
pub struct Daemon {
    client: Client,
    source: Source,
}

#[derive(Clone)]
enum Source {
    Address(Url),
    Runtime(Option<PathBuf>),
}

#[derive(Deserialize)]
struct Runtime {
    port: u16,
    product: String,
}

fn managed_port(runtime: &[u8]) -> Option<u16> {
    let runtime: Runtime = serde_json::from_slice(runtime).ok()?;
    (runtime.product == "DECA" && runtime.port > 0).then_some(runtime.port)
}

#[derive(Debug)]
pub struct Failure(pub StatusCode, pub String, pub Option<String>);

impl Failure {
    pub fn new(status: StatusCode, error: impl Into<String>) -> Self {
        Self(status, error.into(), None)
    }

    pub fn bad(error: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, error)
    }

    fn daemon(error: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_GATEWAY, error)
    }
}

#[derive(Clone, Copy)]
pub enum Credentials<'a> {
    Owner,
    Paired(Option<&'a HeaderValue>),
}

impl Credentials<'_> {
    pub fn apply(self, headers: &mut HeaderMap) {
        if let Self::Paired(token) = self {
            // Go's daemon treats forwarded loopback calls as remote even
            // when our TCP connection is local. The device gate owns roles.
            headers.insert("via", HeaderValue::from_static(VIA));
            if let Some(token) = token {
                headers.insert(DEVICE, token.clone());
            }
        }
    }
}

impl Daemon {
    pub fn from_environment() -> Result<Self, Box<dyn std::error::Error>> {
        let client = Client::builder()
            .no_proxy()
            .redirect(redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(70))
            .build()?;
        let source = match env::var("CAPROCK_RUST_DAEMON") {
            Ok(value) => Source::Address(parse_address(&value)?),
            Err(env::VarError::NotPresent) => Source::Runtime(config_dir()),
            Err(err) => return Err(err.into()),
        };
        Ok(Self { client, source })
    }

    #[cfg(test)]
    pub fn fixture(address: std::net::SocketAddr) -> Self {
        Self {
            client: Client::builder().no_proxy().build().unwrap(),
            source: Source::Address(loopback_address(address.port()).unwrap()),
        }
    }

    pub fn base(&self) -> Result<Url, Failure> {
        match &self.source {
            Source::Address(url) => Ok(url.clone()),
            Source::Runtime(dir) => {
                let port = dir
                    .as_ref()
                    .and_then(|path| fs::read(path.join("runtime.json")).ok())
                    .and_then(|contents| managed_port(&contents))
                    .ok_or_else(|| {
                        Failure::daemon("Start deca-daemon for the selected DECA profile.")
                    })?;
                loopback_address(port).map_err(|_| Failure::daemon("Invalid DECA daemon port."))
            }
        }
    }

    pub fn managed_dir(&self) -> Option<&Path> {
        match &self.source {
            Source::Runtime(dir) => dir.as_deref(),
            Source::Address(_) => None,
        }
    }

    pub async fn healthy(&self) -> bool {
        let Ok(url) = self.base().and_then(|url| {
            url.join("/healthz")
                .map_err(|_| Failure::daemon("Invalid Caprock daemon address."))
        }) else {
            return false;
        };
        let Ok(response) = self
            .client
            .get(url)
            .timeout(Duration::from_secs(2))
            .send()
            .await
        else {
            return false;
        };
        if !response.status().is_success() {
            return false;
        }
        response
            .json::<Value>()
            .await
            .is_ok_and(|value| value["status"] == "ok" && value["version"].is_string())
    }

    pub async fn artifact(
        &self,
        session: &str,
        path: &str,
        range: Option<&HeaderValue>,
    ) -> Result<reqwest::Response, Failure> {
        let mut url = self.base()?;
        url.set_path(&format!("/v1/sessions/{session}/artifact"));
        url.query_pairs_mut().append_pair("path", path);
        let mut request = self.client.get(url);
        if let Some(range) = range {
            request = request.header(axum::http::header::RANGE, range.clone());
        }
        request
            .send()
            .await
            .map_err(|_| Failure::daemon("The preview could not be loaded."))
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, &str)],
        body: Option<&Value>,
        credentials: Credentials<'_>,
    ) -> Result<Value, Failure> {
        let mut url = self.base()?;
        url.set_path(path);
        url.query_pairs_mut().extend_pairs(query);
        let mut headers = HeaderMap::new();
        credentials.apply(&mut headers);
        // Only the local owner's exact unlink route needs runtime authority.
        // Never attach it to a configured address, peer, or redirect.
        if path == "/v1/telegram/nexus/unlink" {
            let runtime = self
                .managed_dir()
                .and_then(|dir| fs::read(dir.join("runtime.json")).ok())
                .filter(|raw| managed_port(raw) == url.port_or_known_default())
                .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
            let secret = runtime
                .as_ref()
                .and_then(|v| v["token"].as_str())
                .filter(|s| {
                    !s.is_empty()
                        && method == Method::POST
                        && matches!(credentials, Credentials::Owner)
                })
                .ok_or_else(|| Failure::bad("Use the managed desktop to unlink a topic."))?;
            let mut auth = HeaderValue::from_str(&format!("Bearer {secret}"))
                .map_err(|_| Failure::bad("Invalid runtime credential."))?;
            auth.set_sensitive(true);
            headers.insert(axum::http::header::AUTHORIZATION, auth);
        }
        let mut request = self.client.request(method, url).headers(headers);
        if let Some(body) = body {
            request = request.json(body);
        }
        let mut response = request
            .send()
            .await
            .map_err(|_| Failure::daemon("The Caprock daemon is unreachable."))?;
        let status = response.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| Failure::daemon("The Caprock daemon response was interrupted."))?
        {
            if bytes.len() + chunk.len() > 8 * 1024 * 1024 {
                return Err(Failure::daemon("The Caprock daemon response is too large."));
            }
            bytes.extend_from_slice(&chunk);
        }
        if status.is_success() {
            if bytes.is_empty() {
                return Ok(Value::Null);
            }
            return serde_json::from_slice(&bytes)
                .map_err(|_| Failure::daemon("The Caprock daemon returned invalid JSON."));
        }
        if !status.is_client_error() && !status.is_server_error() {
            return Err(Failure::daemon(
                "The Caprock daemon returned an unexpected redirect.",
            ));
        }
        let detail = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
        let message = detail["error"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| String::from_utf8_lossy(&bytes).trim().to_owned());
        let code = detail["code"].as_str().map(str::to_owned);
        Err(Failure(status, message.chars().take(500).collect(), code))
    }
}

fn loopback_address(port: u16) -> Result<Url, url_error::Address> {
    parse_address(&format!("http://127.0.0.1:{port}"))
}

fn parse_address(value: &str) -> Result<Url, url_error::Address> {
    let url = Url::parse(value).map_err(|_| url_error::Address)?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"))
        || url.port_or_known_default() == Some(0)
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(url_error::Address);
    }
    Ok(url)
}

mod url_error {
    #[derive(Debug)]
    pub struct Address;

    impl std::fmt::Display for Address {
        fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            out.write_str("CAPROCK_RUST_DAEMON must be a loopback HTTP address")
        }
    }

    impl std::error::Error for Address {}
}

fn config_dir() -> Option<PathBuf> {
    if let Some(dir) = env::var_os("DECA_DATA_DIR").filter(|dir| !dir.is_empty()) {
        return Some(dir.into());
    }
    standard_config_dir()
}

pub fn standard_config_dir() -> Option<PathBuf> {
    windows_or_unix_config().map(|dir| dir.join("deca"))
}

fn windows_or_unix_config() -> Option<PathBuf> {
    if cfg!(windows) {
        return env::var_os("APPDATA").map(PathBuf::from);
    }
    let home = env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "macos") {
        return home.map(|dir| dir.join("Library/Application Support"));
    }
    env::var_os("XDG_CONFIG_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| home.map(|dir| dir.join(".config")))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    Claude,
    Kimi,
    Codex,
    Antigravity,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Launch {
    project_folders: Option<Vec<String>>,
    backend: Backend,
    subscription: Option<String>,
    cwd: String,
    name: Option<String>,
    model: Option<String>,
    permission_mode: Option<String>,
    effort: Option<String>,
    subagent_model: Option<String>,
    prompt: Option<String>,
}

#[derive(Serialize)]
struct Spawn<'a> {
    agent: &'static str,
    subscription: &'a str,
    cwd: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    permission_mode: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    effort: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subagent_model: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt: Option<&'a str>,
}

pub fn sign_in_id(id: &str) -> bool {
    // Match the daemon's legacy IDs as well as today's eight hex digits.
    !matches!(id, "" | "kimi" | "deepseek" | "openrouter")
        && id.len() <= 32
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

impl Launch {
    pub fn body(&self, phone: bool) -> Result<Value, Failure> {
        if self.cwd.trim().is_empty() {
            return Err(Failure::bad("Choose a working folder."));
        }
        if self.project_folders.is_some() && (phone || matches!(self.backend, Backend::Antigravity)) {
            return Err(Failure::bad("Project protection requires desktop Claude Code or Codex."));
        }
        if matches!(self.backend, Backend::Antigravity) {
            if phone
                || [
                    &self.model,
                    &self.permission_mode,
                    &self.subscription,
                    &self.effort,
                    &self.subagent_model,
                ]
                .iter()
                .any(|field| nonempty(field.as_deref()).is_some())
            {
                return Err(Failure::bad("Use Antigravity CLI settings on the desktop."));
            }
            return Ok(serde_json::json!({
                "agent": "custom:antigravity",
                "cwd": self.cwd.trim(),
                "name": nonempty(self.name.as_deref()).unwrap_or("Antigravity"),
                "prompt": nonempty(self.prompt.as_deref()).unwrap_or_default(),
            }));
        }
        let selected = nonempty(self.subscription.as_deref()).unwrap_or("default");
        if !sign_in_id(selected)
            || (selected != "default" && (phone || matches!(self.backend, Backend::Kimi)))
        {
            return Err(Failure::bad("Invalid subscription."));
        }
        let (agent, subscription) = match self.backend {
            Backend::Claude => ("claude", selected),
            Backend::Kimi => ("claude", "kimi"),
            Backend::Codex => ("codex", selected),
            Backend::Antigravity => unreachable!(),
        };
        let permission_mode = nonempty(self.permission_mode.as_deref());
        let effort = nonempty(self.effort.as_deref());
        let subagent_model = nonempty(self.subagent_model.as_deref());
        let model = nonempty(self.model.as_deref());
        if !matches!(
            permission_mode,
            Some("plan" | "acceptEdits" | "bypassPermissions")
        ) {
            return Err(Failure::bad("Choose a supported permission mode."));
        }
        if !matches!(
            effort,
            None | Some("low" | "medium" | "high" | "xhigh" | "max")
        ) || (agent == "codex" && effort == Some("max"))
        {
            return Err(Failure::bad(
                "The selected backend does not support this effort.",
            ));
        }
        if !matches!(subagent_model, None | Some("haiku" | "sonnet" | "opus"))
            || (!matches!(self.backend, Backend::Claude) && subagent_model.is_some())
        {
            return Err(Failure::bad("Choose a Claude Code subagent model."));
        }
        if matches!(self.backend, Backend::Kimi) && model.is_some_and(|id| !id.starts_with("kimi-"))
        {
            return Err(Failure::bad("Choose a Kimi model."));
        }
        let mut payload = serde_json::to_value(Spawn {
            agent,
            subscription,
            cwd: self.cwd.trim(),
            name: nonempty(self.name.as_deref()),
            model,
            permission_mode,
            effort,
            subagent_model,
            prompt: nonempty(self.prompt.as_deref()),
        })
        .expect("spawn is serializable");
        if let Some(folders) = &self.project_folders {
            if permission_mode != Some("acceptEdits") || folders.is_empty() || folders.len() > 32 {
                return Err(Failure::bad("Invalid project permissions."));
            }
            let validate = |s: &str| {
                let path = Path::new(s);
                if !path.is_absolute() || !path.is_dir() || s.chars().any(char::is_control) {
                    return Err(Failure::bad("Choose an existing project folder."));
                }
                path.canonicalize().ok().filter(|p| p.parent().is_some())
                    .ok_or_else(|| Failure::bad("Choose an existing project folder."))
            };
            let cwd = validate(self.cwd.trim())?;
            let mut roots = Vec::new();
            let mut args: Vec<String> = if agent == "codex" {
                payload["permission_mode"] = "default".into();
                ["--sandbox", "workspace-write", "--ask-for-approval", "never",
                 "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
                 "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
                 "-c", "sandbox_workspace_write.network_access=false",
                 "-c", "sandbox_workspace_write.writable_roots=[]"]
                    .into_iter().map(String::from).collect()
            } else {
                vec!["--restricted".into(), "--strict-mcp-config".into(), "--disallowedTools=mcp__caprock".into()]
            };
            for dir in folders {
                let root = validate(dir)?;
                if root != cwd && !roots.contains(&root) {
                    args.push(format!("--add-dir={dir}"));
                }
                roots.push(root);
            }
            if !roots.contains(&cwd) {
                return Err(Failure::bad("Select a folder in this project."));
            }
            payload["args"] = serde_json::json!(args);
        }
        Ok(payload)
    }
}

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_launch_scopes_native_tools() {
        let cwd = std::env::current_dir().unwrap();
        let extra = cwd.join("web");
        for backend in ["claude", "codex"] {
            let mut launch: Launch = serde_json::from_value(serde_json::json!({
                "backend":backend, "cwd":cwd, "project_folders":[cwd, extra], "permission_mode":"acceptEdits"
            })).unwrap();
            let payload = launch.body(false).unwrap();
            let args = payload["args"].as_array().unwrap();
            assert!(args.contains(&serde_json::json!(format!("--add-dir={}", extra.display()))));
            assert!(args.contains(&serde_json::json!(if backend == "codex" { "workspace-write" } else { "--restricted" })));
            assert!(launch.body(true).is_err());
            launch.permission_mode = Some("bypassPermissions".into());
            assert!(launch.body(false).is_err());
            launch.permission_mode = Some("acceptEdits".into());
            launch.project_folders = Some(vec![extra.display().to_string()]);
            assert!(launch.body(false).is_err());
        }
    }

    #[test]
    fn antigravity_uses_only_the_desktop_catalog_command() {
        let mut launch: Launch = serde_json::from_value(serde_json::json!({
            "backend": "antigravity", "cwd": "project", "prompt": "check files"
        }))
        .unwrap();
        assert_eq!(
            launch.body(false).unwrap(),
            serde_json::json!({
                "agent":"custom:antigravity", "cwd":"project", "name":"Antigravity", "prompt":"check files"
            })
        );
        assert!(launch.body(true).is_err());
        launch.permission_mode = Some("bypassPermissions".into());
        assert!(launch.body(false).is_err());
    }

    #[test]
    fn select_sign_in_for_new_sessions() {
        for backend in ["codex", "claude", "kimi"] {
            for id in ["abc123ef", "default", "../other", "openrouter", ""] {
                let launch: Launch = serde_json::from_value(serde_json::json!({
                    "backend":backend, "subscription":id, "cwd":"D:/fixture","permission_mode":"plan"
                })).unwrap();
                if id == "default" || id.is_empty() {
                    assert_eq!(
                        launch.body(false).unwrap()["subscription"],
                        if backend == "kimi" { "kimi" } else { "default" }
                    );
                } else if backend != "kimi" && id == "abc123ef" {
                    assert_eq!(launch.body(false).unwrap()["subscription"], id);
                    assert!(launch.body(true).is_err());
                } else {
                    assert!(launch.body(false).is_err());
                }
            }
        }
    }

    #[test]
    fn managed_profile_requires_the_deca_runtime_marker() {
        assert_eq!(
            managed_port(br#"{"port": 22779, "product":"DECA"}"#),
            Some(22779)
        );
        assert_eq!(managed_port(br#"{"port": 22776}"#), None);
        assert_eq!(
            managed_port(br#"{"port": 22776, "product":"Caprock"}"#),
            None
        );
        assert_eq!(managed_port(br#"{"port": 0, "product":"DECA"}"#), None);
    }
}
