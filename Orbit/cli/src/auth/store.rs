// On-disk part of the device session: session.json (atomic writes, restrictive permissions)
// and session.lock (exclusive advisory lock, std::fs::File::lock family, stable since Rust 1.89).
use std::fs::{File, OpenOptions, TryLockError};
use std::io::Write;
use std::path::{Path, PathBuf};

use super::StoredSession;

pub const SESSION_FILE: &str = "session.json";
pub const LOCK_FILE: &str = "session.lock";

/// Exclusive lock on `<dir>/session.lock`. Held by the daemon for its lifetime, or by a CLI
/// command that runs without a daemon. The OS releases it when the handle is dropped (or the
/// process dies), so a crashed holder never leaves a stale lock behind.
#[derive(Debug)]
pub struct SessionLock {
    file: File,
    path: PathBuf,
}

impl SessionLock {
    /// Takes the lock without waiting; fails when another process (or handle) holds it.
    pub fn try_acquire(dir: &Path) -> anyhow::Result<SessionLock> {
        std::fs::create_dir_all(dir)?;
        let path = dir.join(LOCK_FILE);
        let file = OpenOptions::new().create(true).read(true).write(true).truncate(false).open(&path)?;
        match file.try_lock() {
            Ok(()) => Ok(SessionLock { file, path }),
            Err(TryLockError::WouldBlock) => anyhow::bail!(
                "сессия ArgoLink уже используется другим процессом (занят {}); остановите демон или повторите позже",
                path.display()
            ),
            Err(TryLockError::Error(e)) => Err(e.into()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for SessionLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

/// Writes `bytes` to `path` atomically: unique temp file in the same directory, flush to disk,
/// rename over the target. Readers see either the old or the new content, never a partial file.
/// The temp file is created with mode 0600 on Unix (on Windows the per-user profile ACL applies).
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir)?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    let suffix: u64 = rand::random();
    let tmp = dir.join(format!(".{name}.{}.{suffix:016x}.tmp", std::process::id()));

    let result = (|| {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        // A scanner or indexer can briefly hold the target on Windows; retry a few times.
        let mut last = None;
        for attempt in 0..5 {
            match std::fs::rename(&tmp, path) {
                Ok(()) => return Ok(()),
                Err(e) => {
                    last = Some(e);
                    std::thread::sleep(std::time::Duration::from_millis(20 * (attempt + 1)));
                }
            }
        }
        Err(last.unwrap())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Reads `<dir>/session.json`. A missing or unparsable file means "signed out".
pub fn read_session(dir: &Path) -> anyhow::Result<Option<StoredSession>> {
    let path = dir.join(SESSION_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    match serde_json::from_str::<StoredSession>(&text) {
        Ok(s) if !s.refresh_token.is_empty() => Ok(Some(s)),
        Ok(_) => Ok(None),
        Err(e) => {
            tracing::warn!("{} is unreadable, treating as signed out: {e}", path.display());
            Ok(None)
        }
    }
}

pub fn save_session(dir: &Path, s: &StoredSession) -> std::io::Result<()> {
    let json = serde_json::to_vec_pretty(s).map_err(std::io::Error::other)?;
    write_atomic(&dir.join(SESSION_FILE), &json)
}

pub fn delete_session(dir: &Path) {
    if let Err(e) = std::fs::remove_file(dir.join(SESSION_FILE)) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!("cannot delete session.json: {e}");
        }
    }
}
