// Downloaded results and reference copies under ~/.argolink/assets (daemon-modules.md "assets.rs").
//
// Layout: <root>/<chatSessionId>/<serverJobId>-<n>.<ext> (results) and <root>/<chatSessionId>/ref-<sha16>.<ext>
// (references, deduplicated by sha256). Files appear atomically: written next to their destination as
// `.part`/`.tmp` and renamed into place, so a reader never sees a half-written asset.
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::error::{ApiError, ErrorCode};
use crate::ids::random_hex;
use crate::wire::{EntryReference, SendReference};

/// Max reference size (bytes).
pub const MAX_REFERENCE_BYTES: usize = 20 * 1024 * 1024;

/// Extensions tried by `resolve_ref`.
const KNOWN_EXTS: [&str; 7] = ["png", "jpg", "webp", "gif", "mp4", "webm", "bin"];

pub struct AssetStore {
    root: PathBuf,
}

/// File extension for a result/reference mime type.
pub fn ext_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        _ => "bin",
    }
}

/// Mime type for a stored file extension (inverse of `ext_for_mime`).
pub fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

/// Sniffs png / jpeg / webp from the leading bytes.
pub fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

/// Session ids, asset refs: `[A-Za-z0-9_-]{1,128}` only (no dots, separators or drive letters), so a
/// value can never escape the session directory.
fn is_safe_component(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn err(code: ErrorCode, msg: &str) -> ApiError {
    ApiError::new(code, msg)
}

fn io_err(what: &str, e: std::io::Error) -> ApiError {
    err(ErrorCode::InternalError, &format!("{what}: {e}"))
}

/// sha256 of a file, streamed (blocking; run in `spawn_blocking`).
fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

/// Last path component of a user-supplied name, with control characters removed.
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base.chars().filter(|c| !c.is_control()).take(255).collect();
    cleaned.trim().to_string()
}

impl AssetStore {
    pub fn new(root: PathBuf) -> Self {
        AssetStore { root }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// assets/<session>/
    pub fn session_dir(&self, session_id: &str) -> PathBuf {
        self.root.join(session_id)
    }

    /// assets/<session>/<serverJobId>-<n>.<ext>
    pub fn result_path(&self, session_id: &str, server_job_id: &str, n: u32, mime: &str) -> PathBuf {
        self.root.join(session_id).join(format!("{server_job_id}-{n}.{}", ext_for_mime(mime)))
    }

    /// assets/<session>/ref-<sha16>.<ext>
    pub fn reference_path(&self, session_id: &str, sha256: &str, mime: &str) -> PathBuf {
        let short = sha256.get(..16).unwrap_or(sha256);
        self.root.join(session_id).join(format!("ref-{short}.{}", ext_for_mime(mime)))
    }

    /// Where an in-progress download of `dest` lives (same directory, so the final rename is atomic).
    pub fn part_path(dest: &Path) -> PathBuf {
        let mut s = dest.as_os_str().to_os_string();
        s.push(".part");
        PathBuf::from(s)
    }

    /// Reads a local file or decodes base64; checks size and sniffs png/jpeg/webp; stores a copy.
    ///
    /// Errors: `reference_invalid` (unreadable file, bad base64, empty, neither path nor data),
    /// `payload_too_large` (> 20 MiB), `unsupported_media_type` (not png/jpeg/webp). The stored copy is
    /// named by the content hash, so importing the same image twice yields one file. A `mime` given by the
    /// caller is advisory; the sniffed type wins.
    pub async fn import_reference(
        &self,
        session_id: &str,
        r: &SendReference,
    ) -> Result<(EntryReference, Vec<u8>), ApiError> {
        if !is_safe_component(session_id) {
            return Err(err(ErrorCode::BadRequest, "Некорректный идентификатор чата"));
        }
        let (bytes, default_name) = if let Some(path) = r.path.as_deref().filter(|p| !p.is_empty()) {
            let meta = tokio::fs::metadata(path)
                .await
                .map_err(|e| err(ErrorCode::ReferenceInvalid, &format!("Не удалось прочитать файл «{path}»: {e}")))?;
            if !meta.is_file() {
                return Err(err(ErrorCode::ReferenceInvalid, &format!("«{path}» не является файлом")));
            }
            if meta.len() > MAX_REFERENCE_BYTES as u64 {
                return Err(err(ErrorCode::PayloadTooLarge, "Референс больше 20 МиБ"));
            }
            let bytes = tokio::fs::read(path)
                .await
                .map_err(|e| err(ErrorCode::ReferenceInvalid, &format!("Не удалось прочитать файл «{path}»: {e}")))?;
            let name = Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned());
            (bytes, name)
        } else if let Some(data) = r.data.as_deref() {
            use base64::Engine;
            // Cheap bound before decoding: 4 chars -> 3 bytes.
            if data.len() / 4 * 3 > MAX_REFERENCE_BYTES + 3 {
                return Err(err(ErrorCode::PayloadTooLarge, "Референс больше 20 МиБ"));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data.trim())
                .map_err(|_| err(ErrorCode::ReferenceInvalid, "Референс не является корректным base64"))?;
            (bytes, None)
        } else {
            return Err(err(ErrorCode::ReferenceInvalid, "У референса нет ни path, ни data"));
        };

        if bytes.is_empty() {
            return Err(err(ErrorCode::ReferenceInvalid, "Референс пуст"));
        }
        if bytes.len() > MAX_REFERENCE_BYTES {
            return Err(err(ErrorCode::PayloadTooLarge, "Референс больше 20 МиБ"));
        }
        let mime = sniff_image_mime(&bytes)
            .ok_or_else(|| err(ErrorCode::UnsupportedMediaType, "Поддерживаются только PNG, JPEG и WebP"))?;
        let sha = hex::encode(Sha256::digest(&bytes));
        let dest = self.reference_path(session_id, &sha, mime);

        // Dedupe: an existing copy of the same size is the same content (the name carries 64 bits of the hash).
        let exists = matches!(tokio::fs::metadata(&dest).await, Ok(m) if m.is_file() && m.len() == bytes.len() as u64);
        if !exists {
            let dir = self.session_dir(session_id);
            tokio::fs::create_dir_all(&dir).await.map_err(|e| io_err("не удалось создать каталог файлов чата", e))?;
            let tmp = dir.join(format!(".ref-{}.tmp", random_hex(6)));
            let write = async {
                tokio::fs::write(&tmp, &bytes).await?;
                tokio::fs::rename(&tmp, &dest).await
            };
            if let Err(e) = write.await {
                let _ = tokio::fs::remove_file(&tmp).await;
                return Err(io_err("не удалось сохранить референс", e));
            }
        }

        let name = r
            .name
            .as_deref()
            .map(clean_name)
            .filter(|n| !n.is_empty())
            .or_else(|| default_name.map(|n| clean_name(&n)).filter(|n| !n.is_empty()))
            .unwrap_or_else(|| format!("reference.{}", ext_for_mime(mime)));
        let entry_ref = EntryReference {
            name,
            mime: mime.to_string(),
            vault_path: r.vault_path.clone(),
            r#ref: format!("ref-{}", &sha[..16]),
            field: r.field.clone(),
        };
        Ok((entry_ref, bytes))
    }

    /// tmp file -> verify sha256 against `expected_sha256` -> rename onto `dest` (atomic; replaces an
    /// existing file). `dest` must lie under the assets root. On a checksum mismatch the tmp file is
    /// deleted (a resumed transfer would only reproduce the corruption), `dest` is untouched and the error
    /// is `download_failed`, which the runner counts as a failed attempt.
    pub async fn finalize_download(&self, tmp: &Path, dest: &Path, expected_sha256: &str) -> Result<(), ApiError> {
        let inside = dest.starts_with(&self.root)
            && dest.components().all(|c| !matches!(c, Component::ParentDir));
        if !inside {
            return Err(err(ErrorCode::BadRequest, "Путь результата вне каталога файлов"));
        }
        let tmp_owned = tmp.to_path_buf();
        let actual = tokio::task::spawn_blocking(move || sha256_file(&tmp_owned))
            .await
            .map_err(|e| err(ErrorCode::InternalError, &format!("проверка файла прервана: {e}")))?
            .map_err(|e| io_err("не удалось прочитать скачанный файл", e))?;
        if !actual.eq_ignore_ascii_case(expected_sha256.trim()) {
            let _ = tokio::fs::remove_file(tmp).await;
            return Err(err(ErrorCode::DownloadFailed, "Контрольная сумма скачанного файла не совпала"));
        }
        if let Some(dir) = dest.parent() {
            tokio::fs::create_dir_all(dir).await.map_err(|e| io_err("не удалось создать каталог файлов", e))?;
        }
        // Flush data to disk before the rename so a crash cannot leave a renamed but empty file.
        let f = tokio::fs::OpenOptions::new()
            .write(true)
            .open(tmp)
            .await
            .map_err(|e| io_err("не удалось открыть скачанный файл", e))?;
        f.sync_all().await.map_err(|e| io_err("не удалось сбросить файл на диск", e))?;
        drop(f);
        tokio::fs::rename(tmp, dest).await.map_err(|e| io_err("не удалось сохранить результат", e))?;
        Ok(())
    }

    /// `ref` -> (path, mime); None if unknown. Only `[A-Za-z0-9_-]` ids are accepted, so no ref can
    /// traverse out of the session directory; symlinks and directories are ignored.
    pub fn resolve_ref(&self, session_id: &str, r#ref: &str) -> Option<(PathBuf, String)> {
        if !is_safe_component(session_id) || !is_safe_component(r#ref) {
            return None;
        }
        let dir = self.session_dir(session_id);
        KNOWN_EXTS.iter().find_map(|ext| {
            let p = dir.join(format!("{}.{ext}", r#ref));
            let meta = std::fs::symlink_metadata(&p).ok()?;
            meta.is_file().then(|| (p, mime_for_ext(ext).to_string()))
        })
    }

    /// Removes the session folder with everything in it; a missing folder is fine.
    pub fn delete_session(&self, session_id: &str) -> std::io::Result<()> {
        if !is_safe_component(session_id) {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid session id"));
        }
        match std::fs::remove_dir_all(self.session_dir(session_id)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }
}
