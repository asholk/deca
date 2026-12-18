// fal.ai provider: its own API key (separate from the ArgoLink sign-in), the queue API client,
// result downloads and the in-memory job list the daemon serves under /api/fal/*.
//
// - The key lives in `<config dir>/fal.json` (atomic write, same protection as session.json) or in
//   the `FAL_KEY` environment variable (wins). It is read on every call, so a key saved while the
//   daemon runs is picked up without a restart. The key is never logged or returned, only a hint.
// - Queue API: POST https://queue.fal.run/<endpoint> -> { request_id, status_url, response_url };
//   GET status_url until COMPLETED; GET response_url for the result JSON. Every `url` of a file in
//   the result (`audio.url`, `images[].url`, ...) is downloaded into `<config dir>/fal/<job id>/`.
// - fal bills the fal account of the key directly; ArgoLink balances and limits are not involved.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::auth::write_atomic;
use crate::error::{ApiError, ErrorCode};

/// Key file in the config dir.
pub const KEY_FILE: &str = "fal.json";
/// Environment variable that overrides the key file.
pub const KEY_ENV: &str = "FAL_KEY";
/// Results directory in the config dir.
pub const RESULTS_DIR: &str = "fal";
pub const DEFAULT_QUEUE_URL: &str = "https://queue.fal.run";

/// Presets for the ElevenLabs models on fal (newest versions as of 2026-11).
pub const MODEL_TTS: &str = "elevenlabs/tts/eleven-v4";
pub const MODEL_TTS_TURBO: &str = "elevenlabs/tts/eleven-v4-turbo";
pub const MODEL_SFX: &str = "elevenlabs/sound-effects/v3";
pub const MODEL_MUSIC: &str = "elevenlabs/music/v2.5";

/// Limits of one run.
const POLL_INTERVAL: Duration = Duration::from_secs(2);
const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_FILES: usize = 32;
/// Jobs kept in the daemon's list (oldest finished ones are dropped).
const MAX_JOBS: usize = 200;

// ---------- key ----------

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredKey {
    key: String,
    saved_at: String,
}

/// Where the active key comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum KeySource {
    Env,
    File,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<KeySource>,
    /// Last 4 characters only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved_at: Option<String>,
}

/// fal keys look like `<key_id>:<key_secret>`. Pasting often brings extras along: a BOM, control
/// characters (Ctrl+V in a hidden prompt), surrounding quotes, `FAL_KEY=` or `Key ` prefixes; those
/// are removed. The error says what is wrong without echoing the key.
pub fn validate_key(key: &str) -> Result<String, ApiError> {
    let mut k: String = key.chars().filter(|c| !c.is_control() && !matches!(c, '\u{feff}' | '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{2060}')).collect();
    k = k.trim().to_string();
    for prefix in ["FAL_KEY=", "fal_key=", "$env:FAL_KEY=", "export FAL_KEY=", "Authorization:", "Key ", "key "] {
        if let Some(rest) = k.strip_prefix(prefix) {
            k = rest.trim().to_string();
        }
    }
    k = k.trim_matches(|c| matches!(c, '"' | '\'' | '`' | '«' | '»' | '“' | '”')).trim().to_string();
    let bad = |msg: String| {
        ApiError::new(ErrorCode::InvalidParams, format!("Ключ fal не похож на настоящий (ожидается <key_id>:<key_secret>): {msg}"))
    };
    if k.is_empty() {
        return Err(bad("пустая строка — вставка не сработала; в окне PowerShell вставляйте правой кнопкой мыши".into()));
    }
    if let Some((i, c)) = k.chars().enumerate().find(|(_, c)| !c.is_ascii_graphic()) {
        let what = if c.is_whitespace() { "пробел".to_string() } else { format!("символ U+{:04X}", c as u32) };
        return Err(bad(format!("{what} на позиции {} из {}", i + 1, k.chars().count())));
    }
    if k.len() < 16 || k.len() > 512 {
        return Err(bad(format!("длина {} символов", k.len())));
    }
    if !k.contains(':') {
        return Err(bad(format!("нет двоеточия между key_id и key_secret (длина {})", k.len())));
    }
    Ok(k)
}

fn hint(key: &str) -> String {
    let tail: String = key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("…{tail}")
}

fn env_key() -> Option<String> {
    std::env::var(KEY_ENV).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn read_file(dir: &Path) -> Option<StoredKey> {
    let text = std::fs::read_to_string(dir.join(KEY_FILE)).ok()?;
    serde_json::from_str::<StoredKey>(&text).ok().filter(|k| !k.key.trim().is_empty())
}

/// The active key: `FAL_KEY`, else `fal.json`.
pub fn load_key(dir: &Path) -> Option<String> {
    env_key().or_else(|| read_file(dir).map(|k| k.key))
}

pub fn key_status(dir: &Path) -> KeyStatus {
    if let Some(k) = env_key() {
        return KeyStatus { configured: true, source: Some(KeySource::Env), hint: Some(hint(&k)), saved_at: None };
    }
    match read_file(dir) {
        Some(s) => KeyStatus { configured: true, source: Some(KeySource::File), hint: Some(hint(&s.key)), saved_at: Some(s.saved_at) },
        None => KeyStatus { configured: false, source: None, hint: None, saved_at: None },
    }
}

pub fn save_key(dir: &Path, key: &str) -> Result<KeyStatus, ApiError> {
    let key = validate_key(key)?;
    let stored = StoredKey { key, saved_at: chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string() };
    let json = serde_json::to_vec_pretty(&stored).map_err(|e| internal(format!("fal.json: {e}")))?;
    write_atomic(&dir.join(KEY_FILE), &json).map_err(|e| internal(format!("Не удалось сохранить ключ fal: {e}")))?;
    Ok(key_status(dir))
}

/// Removes `fal.json`; `true` when there was a file.
pub fn delete_key(dir: &Path) -> Result<bool, ApiError> {
    match std::fs::remove_file(dir.join(KEY_FILE)) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(internal(format!("Не удалось удалить ключ fal: {e}"))),
    }
}

fn no_key() -> ApiError {
    ApiError::new(
        ErrorCode::UpstreamKeyInvalid,
        "Ключ fal не задан: выполните scripts/set-fal-key.ps1 или `argolink fal key set`",
    )
}

fn internal(msg: impl Into<String>) -> ApiError {
    ApiError::new(ErrorCode::InternalError, msg)
}

// ---------- client ----------

/// Endpoint ids like `elevenlabs/tts/eleven-v4` or `fal-ai/flux/dev`.
pub fn validate_model(model: &str) -> Result<String, ApiError> {
    let m = model.trim().trim_matches('/');
    let ok = !m.is_empty()
        && m.len() <= 200
        && m.contains('/')
        && !m.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..")
        && m.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'));
    if !ok {
        return Err(ApiError::new(ErrorCode::ModelUnknown, format!("Некорректный идентификатор модели fal: {model}")));
    }
    Ok(m.to_string())
}

#[derive(Debug, Clone, Deserialize)]
pub struct Submitted {
    pub request_id: String,
    pub status_url: String,
    pub response_url: String,
}

#[derive(Debug, Clone)]
pub struct FalClient {
    http: reqwest::Client,
    key: String,
    queue_url: String,
}

impl FalClient {
    pub fn new(key: String) -> Result<Self, ApiError> {
        Self::with_base(key, DEFAULT_QUEUE_URL)
    }

    /// Client with the key of `dir` (env wins); `upstream_key_invalid` when there is none.
    pub fn from_dir(dir: &Path) -> Result<Self, ApiError> {
        let key = load_key(dir).ok_or_else(no_key)?;
        let base = std::env::var("ARGOLINK_FAL_QUEUE_URL").unwrap_or_else(|_| DEFAULT_QUEUE_URL.to_string());
        Self::with_base(key, &base)
    }

    pub fn with_base(key: String, queue_url: &str) -> Result<Self, ApiError> {
        let http = reqwest::Client::builder()
            .user_agent(format!("argolink/{}", crate::VERSION))
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| internal(format!("HTTP-клиент: {e}")))?;
        Ok(FalClient { http, key, queue_url: queue_url.trim_end_matches('/').to_string() })
    }

    fn auth(&self, rb: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        rb.header(reqwest::header::AUTHORIZATION, format!("Key {}", self.key))
    }

    /// Requests may only follow URLs on the queue host (status/response URLs come from fal).
    fn check_url(&self, url: &str) -> Result<(), ApiError> {
        let ok = match (url::Url::parse(url), url::Url::parse(&self.queue_url)) {
            (Ok(a), Ok(b)) => a.origin() == b.origin(),
            _ => false,
        };
        if ok { Ok(()) } else { Err(ApiError::new(ErrorCode::UpstreamError, "fal вернул ссылку на чужой адрес")) }
    }

    pub async fn submit(&self, model: &str, input: &Value) -> Result<Submitted, ApiError> {
        let model = validate_model(model)?;
        let url = format!("{}/{}", self.queue_url, model);
        let resp = self.auth(self.http.post(&url)).json(input).send().await.map_err(transport)?;
        let v = read(resp).await?;
        let s: Submitted = serde_json::from_value(v).map_err(|e| ApiError::new(ErrorCode::UpstreamError, format!("fal: неожиданный ответ на постановку в очередь: {e}")))?;
        self.check_url(&s.status_url)?;
        self.check_url(&s.response_url)?;
        Ok(s)
    }

    /// `IN_QUEUE` / `IN_PROGRESS` / `COMPLETED` (+ queue position when known).
    pub async fn status(&self, status_url: &str) -> Result<(String, Option<u64>), ApiError> {
        self.check_url(status_url)?;
        let resp = self.auth(self.http.get(status_url)).send().await.map_err(transport)?;
        let v = read(resp).await?;
        let st = v.get("status").and_then(Value::as_str).unwrap_or("").to_string();
        Ok((st, v.get("queue_position").and_then(Value::as_u64)))
    }

    pub async fn result(&self, response_url: &str) -> Result<Value, ApiError> {
        self.check_url(response_url)?;
        let resp = self.auth(self.http.get(response_url)).send().await.map_err(transport)?;
        read(resp).await
    }

    /// Downloads a result file (public fal CDN URL, no key sent) into `dest`.
    pub async fn download(&self, url: &str, dest: &Path) -> Result<u64, ApiError> {
        let u = url::Url::parse(url).map_err(|_| ApiError::new(ErrorCode::DownloadFailed, "fal: некорректная ссылка на файл"))?;
        let loopback = matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        if u.scheme() != "https" && !(u.scheme() == "http" && loopback) {
            return Err(ApiError::new(ErrorCode::DownloadFailed, "fal: файл доступен только по http"));
        }
        let resp = self.http.get(u).timeout(Duration::from_secs(600)).send().await.map_err(transport)?;
        if !resp.status().is_success() {
            return Err(ApiError::new(ErrorCode::DownloadFailed, format!("fal: скачивание файла: HTTP {}", resp.status().as_u16())));
        }
        let bytes = resp.bytes().await.map_err(transport)?;
        if let Some(p) = dest.parent() {
            std::fs::create_dir_all(p).map_err(|e| internal(format!("{}: {e}", p.display())))?;
        }
        std::fs::write(dest, &bytes).map_err(|e| internal(format!("{}: {e}", dest.display())))?;
        Ok(bytes.len() as u64)
    }
}

fn transport(e: reqwest::Error) -> ApiError {
    if e.is_timeout() {
        return ApiError::new(ErrorCode::UpstreamTimeout, "fal не ответил вовремя");
    }
    ApiError::unreachable(format!("fal недоступен: {}", without_url(&e)))
}

/// reqwest errors carry the URL; strip it (no query secrets, shorter messages).
fn without_url(e: &reqwest::Error) -> String {
    let mut s = e.to_string();
    if let Some(u) = e.url() {
        s = s.replace(u.as_str(), "fal");
    }
    s
}

async fn read(resp: reqwest::Response) -> Result<Value, ApiError> {
    let status = resp.status().as_u16();
    let text = resp.text().await.map_err(transport)?;
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::String(text.chars().take(500).collect()));
    if (200..300).contains(&status) {
        return Ok(v);
    }
    let detail = match &v {
        Value::Object(m) => m.get("detail").or_else(|| m.get("error")).or_else(|| m.get("message")).map(|d| match d {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        }),
        Value::String(s) => Some(s.clone()),
        _ => None,
    }
    .unwrap_or_default();
    let detail: String = detail.chars().take(800).collect();
    let (code, msg) = match status {
        401 | 403 => (ErrorCode::UpstreamKeyInvalid, "fal отклонил ключ (проверьте ключ fal)".to_string()),
        402 => (ErrorCode::UpstreamBalanceLow, "На счёте fal недостаточно средств".to_string()),
        404 => (ErrorCode::ModelUnknown, "fal: модель или задача не найдена".to_string()),
        422 | 400 => (ErrorCode::InvalidParams, "fal: некорректные параметры".to_string()),
        429 => (ErrorCode::RateLimited, "fal: слишком много запросов".to_string()),
        _ => (ErrorCode::UpstreamError, format!("fal: ошибка HTTP {status}")),
    };
    let message = if detail.is_empty() { msg } else { format!("{msg}: {detail}") };
    let mut err = ApiError::new(code, message);
    err.details = Some(serde_json::json!({ "status": status }));
    Err(err)
}

// ---------- jobs ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum FalState {
    Queued,
    Running,
    Downloading,
    Succeeded,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FalFile {
    pub name: String,
    pub path: String,
    pub url: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FalError {
    pub code: ErrorCode,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FalJob {
    pub id: String,
    pub model: String,
    pub state: FalState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queue_position: Option<u64>,
    pub created_at: String,
    pub updated_at: String,
    pub files: Vec<FalFile>,
    /// fal's result JSON.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<FalError>,
    /// Folder with the downloaded files and `result.json`.
    pub dir: String,
}

impl FalJob {
    pub fn is_done(&self) -> bool {
        matches!(self.state, FalState::Succeeded | FalState::Failed)
    }
}

fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Every `{ "url": "https://..." }` in the result, in document order, with a file-name hint.
pub fn result_files(v: &Value) -> Vec<(String, Option<String>)> {
    fn walk(v: &Value, out: &mut Vec<(String, Option<String>)>) {
        match v {
            Value::Object(m) => {
                if let Some(Value::String(u)) = m.get("url") {
                    if u.starts_with("https://") || u.starts_with("http://127.0.0.1:") {
                        let name = m.get("file_name").and_then(Value::as_str).map(str::to_string);
                        out.push((u.clone(), name));
                    }
                }
                for (k, child) in m {
                    if k != "url" {
                        walk(child, out);
                    }
                }
            }
            Value::Array(a) => a.iter().for_each(|c| walk(c, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(v, &mut out);
    out.dedup_by(|a, b| a.0 == b.0);
    out.truncate(MAX_FILES);
    out
}

/// Safe local file name: the hint or the URL's last segment, `NN_` prefix keeps them unique.
pub fn file_name(index: usize, url: &str, hint: Option<&str>) -> String {
    let raw = hint
        .map(str::to_string)
        .or_else(|| url::Url::parse(url).ok().and_then(|u| u.path_segments()?.next_back().map(str::to_string)))
        .unwrap_or_default();
    let clean: String = raw
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .collect::<String>()
        .trim_matches('.')
        .chars()
        .take(100)
        .collect();
    let clean = if clean.is_empty() { "file".to_string() } else { clean };
    format!("{:02}_{clean}", index + 1)
}

/// Progress callback of `run_to_end` (state, queue position).
pub type Progress<'a> = &'a (dyn Fn(FalState, Option<u64>) + Send + Sync);

/// Submits, waits, downloads. Errors are returned as `ApiError`; partial progress goes to `progress`.
pub async fn run_to_end(
    client: &FalClient,
    model: &str,
    input: &Value,
    out_dir: &Path,
    progress: Progress<'_>,
    request_id: &(dyn Fn(&str) + Send + Sync),
) -> Result<(Value, Vec<FalFile>), ApiError> {
    let sub = client.submit(model, input).await?;
    request_id(&sub.request_id);
    let deadline = tokio::time::Instant::now() + RUN_TIMEOUT;
    let mut transient = 0u32;
    loop {
        if tokio::time::Instant::now() > deadline {
            return Err(ApiError::new(ErrorCode::UpstreamTimeout, "fal не закончил задачу за 30 минут"));
        }
        match client.status(&sub.status_url).await {
            Ok((st, pos)) => {
                transient = 0;
                match st.as_str() {
                    "COMPLETED" => break,
                    "IN_QUEUE" => progress(FalState::Queued, pos),
                    _ => progress(FalState::Running, None),
                }
            }
            Err(e) if matches!(e.code, ErrorCode::ServerUnreachable | ErrorCode::UpstreamTimeout | ErrorCode::RateLimited | ErrorCode::UpstreamError) && transient < 10 => {
                transient += 1;
                tracing::warn!("fal status: {e}");
            }
            Err(e) => return Err(e),
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
    let result = client.result(&sub.response_url).await?;
    progress(FalState::Downloading, None);
    std::fs::create_dir_all(out_dir).map_err(|e| internal(format!("{}: {e}", out_dir.display())))?;
    let pretty = serde_json::to_vec_pretty(&result).unwrap_or_default();
    let _ = std::fs::write(out_dir.join("result.json"), pretty);
    let mut files = Vec::new();
    for (i, (url, hint)) in result_files(&result).into_iter().enumerate() {
        let name = file_name(i, &url, hint.as_deref());
        let path = out_dir.join(&name);
        let size = client.download(&url, &path).await?;
        files.push(FalFile { name, path: path.display().to_string(), url, size });
    }
    Ok((result, files))
}

/// Jobs started through the daemon (memory only; files and result.json stay on disk).
#[derive(Clone)]
pub struct FalJobs {
    dir: PathBuf,
    jobs: Arc<Mutex<Vec<FalJob>>>,
}

impl FalJobs {
    pub fn new(config_dir: &Path) -> Self {
        FalJobs { dir: config_dir.to_path_buf(), jobs: Arc::default() }
    }

    pub fn results_dir(&self) -> PathBuf {
        self.dir.join(RESULTS_DIR)
    }

    pub async fn list(&self) -> Vec<FalJob> {
        let mut v = self.jobs.lock().await.clone();
        v.reverse();
        v
    }

    pub async fn get(&self, id: &str) -> Option<FalJob> {
        self.jobs.lock().await.iter().find(|j| j.id == id).cloned()
    }

    async fn update(&self, id: &str, f: impl FnOnce(&mut FalJob)) {
        if let Some(j) = self.jobs.lock().await.iter_mut().find(|j| j.id == id) {
            f(j);
            j.updated_at = now();
        }
    }

    /// Starts a job in the background (key checked first) and returns it in `queued`.
    pub async fn start(&self, model: &str, input: Value) -> Result<FalJob, ApiError> {
        let model = validate_model(model)?;
        if !input.is_object() {
            return Err(ApiError::new(ErrorCode::InvalidParams, "input должен быть JSON-объектом"));
        }
        let client = FalClient::from_dir(&self.dir)?;
        let id = crate::ids::new_id("fal");
        let out_dir = self.results_dir().join(&id);
        let t = now();
        let job = FalJob {
            id: id.clone(),
            model: model.clone(),
            state: FalState::Queued,
            request_id: None,
            queue_position: None,
            created_at: t.clone(),
            updated_at: t,
            files: Vec::new(),
            result: None,
            error: None,
            dir: out_dir.display().to_string(),
        };
        {
            let mut jobs = self.jobs.lock().await;
            jobs.push(job.clone());
            if jobs.len() > MAX_JOBS {
                if let Some(pos) = jobs.iter().position(FalJob::is_done) {
                    jobs.remove(pos);
                }
            }
        }
        let me = self.clone();
        tokio::spawn(async move {
            let rt = tokio::runtime::Handle::current();
            let (m1, id1) = (me.clone(), id.clone());
            let progress = move |st: FalState, pos: Option<u64>| {
                let (m, i) = (m1.clone(), id1.clone());
                rt.spawn(async move { m.update(&i, |j| { j.state = st; j.queue_position = pos; }).await });
            };
            let rt2 = tokio::runtime::Handle::current();
            let (m2, id2) = (me.clone(), id.clone());
            let on_request = move |rid: &str| {
                let (m, i, r) = (m2.clone(), id2.clone(), rid.to_string());
                rt2.spawn(async move { m.update(&i, |j| j.request_id = Some(r)).await });
            };
            let r = run_to_end(&client, &model, &input, &out_dir, &progress, &on_request).await;
            // Let the progress updates spawned above land before the final state.
            tokio::task::yield_now().await;
            me.update(&id, |j| match r {
                Ok((result, files)) => {
                    j.state = FalState::Succeeded;
                    j.queue_position = None;
                    j.result = Some(result);
                    j.files = files;
                }
                Err(e) => {
                    tracing::warn!(job = %j.id, "fal job failed: {e}");
                    j.state = FalState::Failed;
                    j.queue_position = None;
                    j.error = Some(FalError { code: e.code, message: e.message });
                }
            })
            .await;
        });
        Ok(job)
    }
}

/// Input of a preset command/route.
pub fn preset_input(preset: &str, text: &str, extra: &HashMap<String, Value>) -> Result<(String, Value), ApiError> {
    let (model, field) = match preset {
        "tts" => (MODEL_TTS, "text"),
        "tts-turbo" => (MODEL_TTS_TURBO, "text"),
        "sfx" => (MODEL_SFX, "text"),
        "music" => (MODEL_MUSIC, "prompt"),
        other => return Err(ApiError::new(ErrorCode::ModelUnknown, format!("Неизвестный пресет fal: {other}"))),
    };
    let mut obj = serde_json::Map::new();
    obj.insert(field.to_string(), Value::String(text.to_string()));
    for (k, v) in extra {
        obj.insert(k.clone(), v.clone());
    }
    Ok((model.to_string(), Value::Object(obj)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_ids() {
        assert!(validate_model("elevenlabs/tts/eleven-v4").is_ok());
        assert!(validate_model("fal-ai/flux/dev").is_ok());
        assert!(validate_model("nomodel").is_err());
        assert!(validate_model("a/../b").is_err());
        assert!(validate_model("a/b?x=1").is_err());
    }

    #[test]
    fn files_in_result() {
        let v = serde_json::json!({
            "audio": { "url": "https://v3.fal.media/files/x/out.mp3", "file_name": "speech.mp3" },
            "images": [{ "url": "https://v3.fal.media/a.png" }, { "url": "http://insecure/b.png" }]
        });
        let f = result_files(&v);
        assert_eq!(f.len(), 2);
        assert_eq!(file_name(0, &f[0].0, f[0].1.as_deref()), "01_speech.mp3");
        assert_eq!(file_name(1, "https://h/x/../we ird.png", None), "02_we_20ird.png");
    }

    #[test]
    fn key_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        // The env var would win; this test only runs meaningfully without it.
        if std::env::var(KEY_ENV).is_ok() {
            return;
        }
        assert!(!key_status(dir.path()).configured);
        assert!(save_key(dir.path(), "short").is_err());
        let st = save_key(dir.path(), "0123abcd-0000:fedcba9876543210").unwrap();
        assert!(st.configured);
        assert_eq!(st.hint.as_deref(), Some("…3210"));
        assert_eq!(load_key(dir.path()).as_deref(), Some("0123abcd-0000:fedcba9876543210"));
        assert!(delete_key(dir.path()).unwrap());
        assert!(!key_status(dir.path()).configured);
    }

    #[test]
    fn pasted_key_extras_are_removed() {
        let k = "0123abcd-0000-1111:fedcba9876543210";
        for raw in [
            format!("{k}\r\n"),
            format!("\u{feff}{k}"),
            format!("\u{16}{k}"),
            format!("\"{k}\""),
            format!("FAL_KEY=\"{k}\""),
            format!("Key {k}"),
            format!("  {k}  "),
        ] {
            assert_eq!(validate_key(&raw).unwrap(), k, "{raw:?}");
        }
        let e = validate_key("abc def:0123456789abcdef").unwrap_err();
        assert!(e.message.contains("пробел на позиции 4"), "{}", e.message);
        assert!(!e.message.contains("0123456789"), "the key must not be echoed");
        assert!(validate_key("0123456789abcdef0123").unwrap_err().message.contains("двоеточия"));
        assert!(validate_key("\u{16}").unwrap_err().message.contains("пустая"));
    }

    #[test]
    fn presets() {
        let (m, v) = preset_input("music", "calm piano", &HashMap::new()).unwrap();
        assert_eq!(m, MODEL_MUSIC);
        assert_eq!(v["prompt"], "calm piano");
        assert!(preset_input("nope", "x", &HashMap::new()).is_err());
    }
}
