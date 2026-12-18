// Daemon/CLI configuration in ~/.argolink/config.json (daemon-modules.md "config.rs").
//
// File permissions: on Unix the directory is created 0700 and config.json is written 0600 (it holds the
// local daemon token). On Windows there is no chmod; the file inherits the ACL of `%USERPROFILE%\.argolink`,
// which by default is readable only by the user, SYSTEM and administrators. We do not touch ACLs (best effort).
use std::io::Write;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};

pub const DEFAULT_PORT: u16 = 47851;
pub const DEFAULT_BIND: &str = "127.0.0.1";
/// File name inside the config directory.
pub const FILE_NAME: &str = "config.json";

fn default_port() -> u16 {
    DEFAULT_PORT
}

fn default_bind() -> String {
    DEFAULT_BIND.to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    /// 64 hex chars.
    pub token: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_bind")]
    pub bind: String,
    /// 16 hex chars.
    pub machine_id: String,
    #[serde(default)]
    pub allow_remote: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    /// Unknown keys are preserved on save.
    #[serde(flatten)]
    pub extra: serde_json::Map<String, serde_json::Value>,
}

fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Config {
    /// `--config-dir` override, else `~/.argolink` (Windows `%USERPROFILE%\.argolink`).
    pub fn dir(override_dir: Option<&Path>) -> PathBuf {
        match override_dir {
            Some(d) => d.to_path_buf(),
            None => dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join(".argolink"),
        }
    }

    /// A fresh config with a new token and machine id.
    pub fn generate() -> Config {
        Config {
            token: crate::ids::new_daemon_token(),
            port: DEFAULT_PORT,
            bind: DEFAULT_BIND.to_string(),
            machine_id: crate::ids::new_machine_id(),
            allow_remote: false,
            server_url: None,
            extra: Default::default(),
        }
    }

    /// Loads config.json or creates it (token/machineId from the OS-seeded RNG), 0600 on Unix.
    ///
    /// A missing `token` / `machineId` in an existing file is generated and the file is rewritten;
    /// a malformed value (wrong length / not lower-case hex) or unparsable JSON is an error (the file is
    /// never overwritten in that case).
    pub fn load_or_create(dir: &Path) -> anyhow::Result<Config> {
        let path = dir.join(FILE_NAME);
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let cfg = Config::generate();
                cfg.save(dir)?;
                return Ok(cfg);
            }
            Err(e) => return Err(e).with_context(|| format!("не удалось прочитать {}", path.display())),
        };

        let mut value: serde_json::Value =
            serde_json::from_str(&text).with_context(|| format!("{} содержит некорректный JSON", path.display()))?;
        let obj = value.as_object_mut().with_context(|| format!("{}: ожидался JSON-объект", path.display()))?;
        let mut changed = false;
        if obj.get("token").is_none_or(|v| v.is_null()) {
            obj.insert("token".into(), crate::ids::new_daemon_token().into());
            changed = true;
        }
        if obj.get("machineId").is_none_or(|v| v.is_null()) {
            obj.insert("machineId".into(), crate::ids::new_machine_id().into());
            changed = true;
        }
        if obj.get("serverUrl").is_some_and(|v| v.is_null()) {
            obj.remove("serverUrl");
        }
        let cfg: Config =
            serde_json::from_value(value).with_context(|| format!("{}: некорректные поля конфигурации", path.display()))?;
        if !is_hex(&cfg.token, 64) {
            anyhow::bail!("{}: token должен быть 64 символами hex (нижний регистр)", path.display());
        }
        if !is_hex(&cfg.machine_id, 16) {
            anyhow::bail!("{}: machineId должен быть 16 символами hex (нижний регистр)", path.display());
        }
        if changed {
            cfg.save(dir)?;
        }
        Ok(cfg)
    }

    /// Atomic save: write `config.json.tmp`, fsync, rename over `config.json`. 0600 on Unix.
    pub fn save(&self, dir: &Path) -> anyhow::Result<()> {
        create_private_dir(dir)?;
        let path = dir.join(FILE_NAME);
        let tmp = dir.join(format!("{FILE_NAME}.tmp"));
        let mut body = serde_json::to_vec_pretty(self)?;
        body.push(b'\n');

        let result = (|| -> std::io::Result<()> {
            let mut f = open_private(&tmp)?;
            f.write_all(&body)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, &path)
        })();
        if let Err(e) = result {
            let _ = std::fs::remove_file(&tmp);
            return Err(e).with_context(|| format!("не удалось сохранить {}", path.display()));
        }
        Ok(())
    }

    /// allow_remote ? bind : 127.0.0.1.
    pub fn listen_addr(&self) -> SocketAddr {
        let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let ip = if self.allow_remote { self.bind.parse().unwrap_or(loopback) } else { loopback };
        SocketAddr::new(ip, self.port)
    }
}

#[cfg(unix)]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
}

#[cfg(not(unix))]
fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)
}

/// Creates/truncates `path` with mode 0600 on Unix.
#[cfg(unix)]
fn open_private(path: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)
}

#[cfg(not(unix))]
fn open_private(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().write(true).create(true).truncate(true).open(path)
}
