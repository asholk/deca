// Inputs of a past job: `status <id> --inputs` shows them, `download <id> --inputs` exports them to disk.
//
// Everything comes from the routes of the running daemon: the local job (`find_job`), the session feed
// (`GET /api/sessions/:id/events`) and the stored reference copies (`GET /api/sessions/:id/assets/:ref`).
// The server keeps uploads for 24 hours only and has no API to fetch them, so the daemon copies are the only source.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::daemon_client::DaemonClient;
use crate::error::{ApiError, CliError, ErrorCode};
use crate::wire::{Entry, EntryRole, LocalJob};

/// Page size of the session feed walk (the daemon maximum).
const EVENTS_PAGE_LIMIT: u32 = 1000;

/// Shown whenever the local record of a job (or its user entry) cannot be found.
pub const UNAVAILABLE_MESSAGE: &str = "Входные данные недоступны: локальная запись этой задачи не найдена. \
Сервер хранит загрузки 24 часа и не предоставляет API для их скачивания.";

/// Longest file name (without the `NN_` prefix) written to disk, in UTF-8 bytes (extension included).
const MAX_NAME_BYTES: usize = 150;

/// Distinguishes the temp files of concurrent exports inside one process.
static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn unavailable() -> CliError {
    CliError::Api(ApiError::new(ErrorCode::JobNotFound, UNAVAILABLE_MESSAGE))
}

/// One reference of the user message, in the order it was attached.
#[derive(Debug, Clone, PartialEq)]
pub struct InputReference {
    /// 1-based position.
    pub n: usize,
    pub name: String,
    pub field: Option<String>,
    pub r#ref: String,
    pub mime: String,
}

/// Inputs of one generation, restored from the user entry that started the job.
#[derive(Debug, Clone, PartialEq)]
pub struct JobInputs {
    pub job_id: Option<String>,
    pub local_job_id: String,
    pub session_id: String,
    pub user_entry_id: String,
    pub model: String,
    pub created_at: String,
    pub prompt: String,
    pub params: Value,
    pub references: Vec<InputReference>,
}

/// A reference written to disk.
#[derive(Debug, Clone, PartialEq)]
pub struct ExportedReference {
    pub n: usize,
    pub file: String,
    pub sha256: String,
    pub bytes: u64,
}

// ---------------------------------------------------------------- resolving

/// Pages through the whole feed of a session, upserting entries by id (later versions win).
pub async fn fetch_entries(client: &DaemonClient, session_id: &str) -> Result<Vec<Entry>, CliError> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut after: Option<String> = None;
    loop {
        let page = client.events_page(session_id, after.as_deref(), EVENTS_PAGE_LIMIT).await?;
        if page.reset {
            // The daemon asks to drop everything seen so far.
            entries.clear();
            index.clear();
        }
        for e in page.entries {
            match index.get(&e.id) {
                Some(&i) if !e.id.is_empty() => entries[i] = e,
                _ => {
                    index.insert(e.id.clone(), entries.len());
                    entries.push(e);
                }
            }
        }
        let advanced = after.as_deref() != Some(page.cursor.as_str());
        if !page.has_more || !advanced {
            break;
        }
        after = Some(page.cursor);
    }
    Ok(entries)
}

/// Assistant entry -> its `user_entry_id` -> the user entry. Never guesses by adjacency.
/// `job` (when the daemon still lists it) wins over the ids and timestamp stored in the entry.
fn inputs_from_entries(
    session_id: &str,
    assistant: &Entry,
    job: Option<&LocalJob>,
    entries: &[Entry],
) -> Result<JobInputs, CliError> {
    let user_id = assistant.user_entry_id.as_deref().filter(|s| !s.is_empty()).ok_or_else(unavailable)?;
    let user = entries.iter().find(|e| e.id == user_id && e.role == EntryRole::User).ok_or_else(unavailable)?;

    let references = user
        .references
        .iter()
        .flatten()
        .enumerate()
        .map(|(i, r)| InputReference {
            n: i + 1,
            name: r.name.clone(),
            field: r.field.clone(),
            r#ref: r.r#ref.clone(),
            mime: r.mime.clone(),
        })
        .collect();
    let fallback_model = job.map(|j| j.model.clone()).or_else(|| assistant.model.clone()).unwrap_or_default();
    Ok(JobInputs {
        job_id: job.and_then(|j| j.server_job_id.clone()).or_else(|| assistant.job_id.clone()),
        local_job_id: job.map(|j| j.id.clone()).or_else(|| assistant.local_job_id.clone()).unwrap_or_default(),
        session_id: session_id.to_string(),
        user_entry_id: user.id.clone(),
        model: user.model.clone().filter(|m| !m.is_empty()).unwrap_or(fallback_model),
        created_at: job.map(|j| j.created_at.clone()).unwrap_or_else(|| millis_to_rfc3339(assistant.ts)),
        prompt: user.text.clone(),
        params: Value::Object(user.params.clone().unwrap_or_default()),
        references,
    })
}

fn millis_to_rfc3339(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

/// Resolves the inputs of a listed job from the feed of its session.
pub fn resolve_inputs(job: &LocalJob, entries: &[Entry]) -> Result<JobInputs, CliError> {
    let assistant = entries.iter().find(|e| e.id == job.entry_id).ok_or_else(unavailable)?;
    inputs_from_entries(&job.session_id, assistant, Some(job), entries)
}

/// Loads the feed of the job's session and resolves its inputs.
pub async fn load_inputs(client: &DaemonClient, job: &LocalJob) -> Result<JobInputs, CliError> {
    let entries = match fetch_entries(client, &job.session_id).await {
        Err(CliError::Api(e)) if e.code == ErrorCode::SessionNotFound => return Err(unavailable()),
        other => other?,
    };
    resolve_inputs(job, &entries)
}

/// Feeds of all sessions, one by one (sessions that disappear meanwhile are skipped); `visit` returns false to stop.
async fn scan_sessions<F>(client: &DaemonClient, mut visit: F) -> Result<(), CliError>
where
    F: FnMut(&str, &[Entry]) -> bool,
{
    for s in client.sessions().await?.items {
        let entries = match fetch_entries(client, &s.id).await {
            Err(CliError::Api(e)) if e.code == ErrorCode::SessionNotFound => continue,
            other => other?,
        };
        if !visit(&s.id, &entries) {
            break;
        }
    }
    Ok(())
}

/// Fallback for jobs that `GET /api/jobs` no longer lists (the daemon returns the newest 500 only): looks for an
/// assistant entry with `localJobId == id` (`lj_...`) or `jobId == id` in the feeds of all sessions.
async fn resolve_from_sessions(client: &DaemonClient, id: &str) -> Result<JobInputs, CliError> {
    let mut found: Option<Result<JobInputs, CliError>> = None;
    scan_sessions(client, |session_id, entries| {
        let hit = entries.iter().find(|e| {
            e.role == EntryRole::Assistant
                && if id.starts_with("lj_") { e.local_job_id.as_deref() == Some(id) } else { e.job_id.as_deref() == Some(id) }
        });
        match hit {
            Some(a) => {
                found = Some(inputs_from_entries(session_id, a, None, entries));
                false
            }
            None => true,
        }
    })
    .await?;
    found.unwrap_or_else(|| Err(unavailable()))
}

/// Server job id -> local job id for every generation visible in the session feeds. Complements `GET /api/jobs`,
/// which is capped at 500 jobs.
pub async fn session_job_index(client: &DaemonClient) -> Result<HashMap<String, String>, CliError> {
    let mut map = HashMap::new();
    scan_sessions(client, |_, entries| {
        for e in entries.iter().filter(|e| e.role == EntryRole::Assistant) {
            if let (Some(job), Some(local)) = (&e.job_id, &e.local_job_id) {
                map.entry(job.clone()).or_insert_with(|| local.clone());
            }
        }
        true
    })
    .await?;
    Ok(map)
}

/// `lj_...` / `job_...` -> the inputs (and the local job when the daemon still lists it). An unknown job is
/// reported as "inputs unavailable".
pub async fn resolve(client: &DaemonClient, id: &str) -> Result<(Option<LocalJob>, JobInputs), CliError> {
    match client.find_job(id).await {
        Ok(job) => {
            let inputs = load_inputs(client, &job).await?;
            Ok((Some(job), inputs))
        }
        Err(CliError::Api(e)) if e.code == ErrorCode::JobNotFound || e.status == 404 => Ok((None, resolve_from_sessions(client, id).await?)),
        Err(e) => Err(e),
    }
}

// ---------------------------------------------------------------- rendering

/// Manifest-like JSON. `files` adds `file`/`sha256`/`bytes` per reference (export) or omits them (status).
pub fn inputs_json(inputs: &JobInputs, files: Option<&[ExportedReference]>) -> Value {
    let references: Vec<Value> = inputs
        .references
        .iter()
        .map(|r| {
            let mut v = json!({ "n": r.n, "name": r.name, "field": r.field, "ref": r.r#ref, "mime": r.mime });
            if let Some(f) = files.and_then(|fs| fs.iter().find(|f| f.n == r.n)) {
                v["file"] = json!(f.file);
                v["sha256"] = json!(f.sha256);
                v["bytes"] = json!(f.bytes);
            }
            v
        })
        .collect();
    json!({
        "jobId": inputs.job_id,
        "localJobId": inputs.local_job_id,
        "sessionId": inputs.session_id,
        "userEntryId": inputs.user_entry_id,
        "model": inputs.model,
        "createdAt": inputs.created_at,
        "prompt": inputs.prompt,
        "params": inputs.params,
        "references": references,
    })
}

/// Human-readable text of `status --inputs`.
pub fn render(inputs: &JobInputs) -> String {
    let mut lines = vec![
        format!("Задача: {}", inputs.local_job_id),
        format!("Серверная задача: {}", inputs.job_id.as_deref().unwrap_or("—")),
        format!("Модель: {}", inputs.model),
        format!("Создана: {}", inputs.created_at),
        format!("Параметры: {}", serde_json::to_string(&inputs.params).unwrap_or_else(|_| "{}".into())),
    ];
    if inputs.references.is_empty() {
        lines.push("Референсы: нет".to_string());
    } else {
        lines.push("Референсы:".to_string());
        for r in &inputs.references {
            lines.push(format!("  {}. {}  {}  ({})", r.n, r.field.as_deref().unwrap_or("—"), r.name, r.r#ref));
        }
    }
    lines.push("Запрос:".to_string());
    lines.push(inputs.prompt.clone());
    lines.join("\n")
}

// ---------------------------------------------------------------- export

/// Makes an original file name safe for Windows and POSIX: last path component only, no reserved characters,
/// no trailing dots/spaces, bounded length in bytes (the extension survives truncation).
pub fn sanitize_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') { '_' } else { c })
        .collect();
    let mut s = cleaned.trim_matches(|c: char| c == ' ' || c == '.').to_string();
    if s.len() > MAX_NAME_BYTES {
        // Cut on a char boundary; a short extension survives the truncation.
        let ext = match s.rfind('.') {
            Some(i) if s.len() - i <= 12 => s[i..].to_string(),
            _ => String::new(),
        };
        let mut keep = MAX_NAME_BYTES - ext.len();
        while !s.is_char_boundary(keep) {
            keep -= 1;
        }
        s = s[..keep].trim_end_matches([' ', '.']).to_string() + &ext;
    }
    if s.is_empty() { "file".to_string() } else { s }
}

/// `NN_<sanitized name>`.
pub fn reference_file_name(r: &InputReference) -> String {
    format!("{:02}_{}", r.n, sanitize_file_name(&r.name))
}

fn io_err(path: &Path, e: std::io::Error) -> CliError {
    CliError::Other(anyhow::anyhow!("не удалось записать {}: {e}", path.display()))
}

fn conflict(path: &Path) -> CliError {
    CliError::Other(anyhow::anyhow!(
        "файл {} уже существует и отличается от экспортируемого; выберите другой каталог (--out) или удалите файл",
        path.display()
    ))
}

/// Writes `bytes` unless the same bytes are already there; different content is an error.
fn write_if_new(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    match std::fs::read(path) {
        Ok(existing) if existing == bytes => Ok(()),
        Ok(_) => Err(conflict(path)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => std::fs::write(path, bytes).map_err(|e| io_err(path, e)),
        Err(e) => Err(io_err(path, e)),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Why a reference could not be exported.
enum FetchError {
    /// The daemon has no copy (404): collected and reported after the rest was exported.
    Missing,
    Fatal(CliError),
}

/// Downloads one reference next to its destination, hashes it and moves it in place.
async fn export_reference(
    client: &DaemonClient,
    session_id: &str,
    r: &InputReference,
    out: &Path,
) -> Result<ExportedReference, FetchError> {
    let file = reference_file_name(r);
    let dest = out.join(&file);
    if r.r#ref.is_empty() {
        return Err(FetchError::Missing);
    }
    // Unique per call: concurrent exports into one directory never share (or delete) each other's temp file.
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let tmp = out.join(format!(".{file}.{}-{nanos}-{}.part", std::process::id(), TMP_COUNTER.fetch_add(1, Ordering::Relaxed)));
    match client.save_asset(session_id, &r.r#ref, &tmp).await {
        Ok(_) => {}
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            return Err(match e {
                CliError::Api(a) if a.code == ErrorCode::AssetNotFound || a.status == 404 => FetchError::Missing,
                other => FetchError::Fatal(other),
            });
        }
    }
    let result = (|| -> Result<ExportedReference, CliError> {
        let bytes = std::fs::read(&tmp).map_err(|e| io_err(&tmp, e))?;
        let sha256 = sha256_hex(&bytes);
        match std::fs::read(&dest) {
            Ok(existing) if existing == bytes => {}
            Ok(_) => return Err(conflict(&dest)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::rename(&tmp, &dest).map_err(|e| io_err(&dest, e))?;
            }
            Err(e) => return Err(io_err(&dest, e)),
        }
        Ok(ExportedReference { n: r.n, file: file.clone(), sha256, bytes: bytes.len() as u64 })
    })();
    let _ = std::fs::remove_file(&tmp);
    result.map_err(FetchError::Fatal)
}

/// Result of an export: written (or already identical) paths and the manifest.
#[derive(Debug, Clone)]
pub struct Exported {
    pub files: Vec<PathBuf>,
    pub manifest: Value,
}

/// Exports prompt.txt, params.json, the references (`NN_name`) and, last, inputs.json into `out`.
/// A missing reference copy does not stop the others, but the call then fails (no inputs.json is written).
pub async fn export(client: &DaemonClient, inputs: &JobInputs, out: &Path) -> Result<Exported, CliError> {
    std::fs::create_dir_all(out)
        .map_err(|e| CliError::Other(anyhow::anyhow!("не удалось создать каталог {}: {e}", out.display())))?;

    let mut files = Vec::new();
    let prompt_path = out.join("prompt.txt");
    write_if_new(&prompt_path, inputs.prompt.as_bytes())?;
    files.push(prompt_path);

    let params_path = out.join("params.json");
    let mut params_text = serde_json::to_string_pretty(&inputs.params).map_err(|e| CliError::Other(e.into()))?;
    params_text.push('\n');
    write_if_new(&params_path, params_text.as_bytes())?;
    files.push(params_path);

    let mut exported = Vec::new();
    let mut missing = Vec::new();
    for r in &inputs.references {
        match export_reference(client, &inputs.session_id, r, out).await {
            Ok(x) => {
                files.push(out.join(&x.file));
                exported.push(x);
            }
            Err(FetchError::Missing) => missing.push(r),
            Err(FetchError::Fatal(e)) => return Err(e),
        }
    }
    if !missing.is_empty() {
        let list = missing
            .iter()
            .map(|r| format!("{}. {} ({})", r.n, r.name, r.r#ref))
            .collect::<Vec<_>>()
            .join("; ");
        return Err(CliError::Other(anyhow::anyhow!(
            "Не удалось получить референсы — в демоне нет их копии: {list}. Остальные входные данные экспортированы в {}; inputs.json не создан.",
            out.display()
        )));
    }

    let manifest = inputs_json(inputs, Some(&exported));
    let mut text = serde_json::to_string_pretty(&manifest).map_err(|e| CliError::Other(e.into()))?;
    text.push('\n');
    let manifest_path = out.join("inputs.json");
    write_if_new(&manifest_path, text.as_bytes())?;
    files.push(manifest_path);
    Ok(Exported { files, manifest })
}
