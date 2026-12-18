// argolink image|video <prompt> --model M [--param k=v]... [--ref PATH]... (requires the daemon).
//
// Flow: validate against the catalog (no network), require the running daemon (exit 4 otherwise), send into the
// chat session "CLI", then follow the local job and copy the results to --out.
use std::io::IsTerminal;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;
use serde_json::{Map, Value};

use super::Context;
use super::daemon_client::{DaemonClient, load_catalog};
use super::jobs::phase_text;
use crate::assets::ext_for_mime;
use crate::catalog::{self, Catalog, Model};
use crate::config::Config;
use crate::error::{ApiError, CliError, ErrorCode, exit};
use crate::output::{self, approx_usd, short_money_str};
use crate::wire::{DownloadState, JobError, JobState, LocalJob, LocalPhase, SendReference, SendRequest, SessionCreateRequest};

/// Title of the daemon chat session the CLI sends into.
pub const SESSION_TITLE: &str = "CLI";
/// How often the local job is polled while waiting.
pub const POLL_INTERVAL: Duration = Duration::from_secs(2);
/// Stand-in value for a reference image field while validating (the daemon fills the real ones).
const REF_PLACEHOLDER: &str = "data:image/png;base64,AA==";
/// `SendRequest.references` maximum (daemon.schema.json).
const MAX_REFERENCES: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Image,
    Video,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Image => "image",
            Kind::Video => "video",
        }
    }
}

#[derive(Debug, Clone, Default, clap::Args)]
pub struct Args {
    /// Текст запроса.
    pub prompt: String,
    /// Идентификатор модели (список: argolink models).
    #[arg(long, short = 'm')]
    pub model: String,
    /// Соотношение сторон, например 16:9 (параметр aspect_ratio).
    #[arg(long)]
    pub aspect: Option<String>,
    /// Разрешение, например 2k или 720p (параметр resolution).
    #[arg(long)]
    pub resolution: Option<String>,
    /// Качество (параметр quality; только изображения).
    #[arg(long)]
    pub quality: Option<String>,
    /// Количество изображений (параметр n; только изображения).
    #[arg(short = 'n', long = "count", value_name = "N")]
    pub n: Option<u32>,
    /// Длительность видео в секундах (параметр duration).
    #[arg(long, value_name = "СЕК")]
    pub duration: Option<u32>,
    /// Со звуком (generate_audio=true; только видео).
    #[arg(long)]
    pub audio: bool,
    /// Без звука (generate_audio=false; только видео).
    #[arg(long, conflicts_with = "audio")]
    pub no_audio: bool,
    /// Первый кадр видео (файл изображения).
    #[arg(long, value_name = "ФАЙЛ")]
    pub first_frame: Option<PathBuf>,
    /// Любой параметр модели: k=v; значение читается как JSON (числа, true/false), иначе строка.
    #[arg(long = "param", value_name = "K=V")]
    pub params: Vec<String>,
    /// Референсное изображение (можно несколько раз).
    #[arg(long = "ref", value_name = "ФАЙЛ")]
    pub refs: Vec<PathBuf>,
    /// Идентификатор сессии демона (по умолчанию сессия «CLI»).
    #[arg(long)]
    pub session: Option<String>,
    /// Каталог для результатов (по умолчанию текущий).
    #[arg(long, value_name = "КАТАЛОГ")]
    pub out: Option<PathBuf>,
    /// Не ждать результата: вывести идентификатор задачи и выйти.
    #[arg(long)]
    pub no_wait: bool,
}

// ---------------------------------------------------------------- parameters

/// `k=v`: the value is parsed as JSON (numbers, booleans, arrays...), falling back to a plain string.
pub fn parse_param(s: &str) -> Result<(String, Value), CliError> {
    let Some((key, raw)) = s.split_once('=') else {
        return Err(CliError::Usage(format!("Параметр «{s}» должен иметь вид имя=значение")));
    };
    let key = key.trim();
    if key.is_empty() {
        return Err(CliError::Usage(format!("В параметре «{s}» не указано имя")));
    }
    let value = serde_json::from_str::<Value>(raw.trim()).unwrap_or_else(|_| Value::String(raw.to_string()));
    Ok((key.to_string(), value))
}

/// All `--param` values; a repeated key keeps the last value.
pub fn parse_params(items: &[String]) -> Result<Map<String, Value>, CliError> {
    let mut out = Map::new();
    for item in items {
        let (k, v) = parse_param(item)?;
        out.insert(k, v);
    }
    Ok(out)
}

/// Request ready to be sent to the daemon.
#[derive(Debug, Clone)]
pub struct Prepared {
    pub prompt: String,
    pub model: String,
    /// Params without `prompt` and without reference-image fields.
    pub params: Map<String, Value>,
    /// First frame (if any) first, then `--ref` files; absolute paths.
    pub references: Vec<SendReference>,
    /// Hold estimate in micro-dollars.
    pub estimate_micros: i64,
}

fn usage<T>(msg: impl Into<String>) -> Result<T, CliError> {
    Err(CliError::Usage(msg.into()))
}

fn set_flag(params: &mut Map<String, Value>, flag: &str, name: &str, value: Value) -> Result<(), CliError> {
    if params.contains_key(name) {
        return usage(format!("Параметр «{name}» задан и флагом {flag}, и через --param: оставьте что-то одно"));
    }
    params.insert(name.to_string(), value);
    Ok(())
}

fn existing_file(p: &Path, what: &str) -> Result<PathBuf, CliError> {
    if !p.is_file() {
        return usage(format!("{what}: файл не найден — {}", p.display()));
    }
    std::path::absolute(p).map_err(|e| CliError::Usage(format!("{what}: некорректный путь {}: {e}", p.display())))
}

/// `field` is the catalog parameter that receives the image (the daemon and runner place by it).
fn reference_of(path: &Path, field: &str) -> SendReference {
    SendReference {
        path: Some(path.to_string_lossy().into_owned()),
        field: Some(field.to_string()),
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()),
        ..Default::default()
    }
}

/// Validates the command line against the catalog and builds the daemon request. No network, no daemon.
pub fn prepare(catalog: &Catalog, kind: Kind, args: &Args) -> Result<Prepared, CliError> {
    let prompt = args.prompt.trim().to_string();
    if prompt.is_empty() {
        return usage("Пустой запрос: укажите текст запроса");
    }
    let Some(model) = catalog.model(&args.model) else {
        return usage(format!("Неизвестная модель «{}». Список моделей: argolink models", args.model));
    };
    if model.kind != kind.as_str() {
        let other = if kind == Kind::Image { "video" } else { "image" };
        return usage(format!(
            "Модель «{}» — {}; используйте `argolink {other}`",
            model.id,
            if model.kind == "video" { "видео" } else { "изображения" }
        ));
    }

    let mut params = parse_params(&args.params)?;
    if params.contains_key("prompt") {
        return usage("Запрос задаётся аргументом <prompt>, а не параметром prompt");
    }
    for spec in model.params.iter().filter(|p| p.kind == "image" || p.kind == "image[]") {
        if params.contains_key(&spec.name) {
            return usage(format!(
                "Поле «{}» — изображение: передайте файл через --ref или --first-frame, а не --param",
                spec.name
            ));
        }
    }

    // Shortcuts.
    if let Some(v) = &args.aspect {
        set_flag(&mut params, "--aspect", "aspect_ratio", Value::String(v.clone()))?;
    }
    if let Some(v) = &args.resolution {
        set_flag(&mut params, "--resolution", "resolution", Value::String(v.clone()))?;
    }
    if kind == Kind::Image {
        for (flag, set) in [
            ("--duration", args.duration.is_some()),
            ("--audio", args.audio),
            ("--no-audio", args.no_audio),
            ("--first-frame", args.first_frame.is_some()),
        ] {
            if set {
                return usage(format!("Флаг {flag} относится только к видео (`argolink video`)"));
            }
        }
        if let Some(v) = &args.quality {
            set_flag(&mut params, "--quality", "quality", Value::String(v.clone()))?;
        }
        if let Some(n) = args.n {
            set_flag(&mut params, "-n", "n", Value::from(n))?;
        }
    } else {
        for (flag, set) in [("--quality", args.quality.is_some()), ("-n", args.n.is_some())] {
            if set {
                return usage(format!("Флаг {flag} относится только к изображениям (`argolink image`)"));
            }
        }
        if let Some(d) = args.duration {
            set_flag(&mut params, "--duration", "duration", Value::from(d))?;
        }
        if args.audio || args.no_audio {
            set_flag(&mut params, "--audio/--no-audio", "generate_audio", Value::Bool(args.audio))?;
        }
    }

    // References: the daemon fills the model's image fields from `references` (first frame first).
    let single_field = model.params.iter().find(|p| p.kind == "image").map(|p| p.name.clone());
    let list_field = model.params.iter().find(|p| p.kind == "image[]").map(|p| p.name.clone());
    let mut references = Vec::new();
    let mut validated = params.clone();
    if let Some(p) = &args.first_frame {
        let Some(field) = &single_field else {
            return usage(format!("Модель «{}» не принимает первый кадр (--first-frame)", model.id));
        };
        references.push(reference_of(&existing_file(p, "--first-frame")?, field));
        validated.insert(field.clone(), Value::String(REF_PLACEHOLDER.into()));
    }
    if !args.refs.is_empty() {
        let Some(field) = &list_field else {
            return usage(format!("Модель «{}» не принимает референсные изображения (--ref)", model.id));
        };
        let mut placeholders = Vec::new();
        for p in &args.refs {
            references.push(reference_of(&existing_file(p, "--ref")?, field));
            placeholders.push(Value::String(REF_PLACEHOLDER.into()));
        }
        validated.insert(field.clone(), Value::Array(placeholders));
    }
    if references.len() > MAX_REFERENCES {
        return usage(format!("Слишком много изображений: {} (максимум {MAX_REFERENCES})", references.len()));
    }

    validated.insert("prompt".into(), Value::String(prompt.clone()));
    if let Err(issues) = catalog::validate(model, &validated)? {
        return usage(issues_message(model, &issues));
    }
    let estimate_micros = catalog::estimate_micros(model, &validated)?;
    Ok(Prepared { prompt, model: model.id.clone(), params, references, estimate_micros })
}

fn issues_message(model: &Model, issues: &[catalog::Issue]) -> String {
    let mut msg = format!("Параметры не подходят для модели «{}»:", model.id);
    for i in issues {
        msg.push_str(&format!("\n  - {}", i.message));
    }
    if issues.iter().any(|i| i.code == "unknown_param") {
        let names: Vec<&str> = model.params.iter().map(|p| p.name.as_str()).collect();
        msg.push_str(&format!("\nПараметры этой модели: {}", names.join(", ")));
    }
    msg
}

// ---------------------------------------------------------------- job tracking

/// Where a local job stands, from the CLI's point of view.
#[derive(Debug)]
pub enum Progress {
    Running,
    /// Succeeded and downloaded by the daemon.
    Done,
    Failed(CliError),
}

/// Maps a stored job error to a CLI error: budget/auth/network codes keep their own exit code, the rest is "job failed".
pub fn job_error(err: Option<&JobError>, fallback: &str) -> CliError {
    let Some(e) = err else { return CliError::JobFailed(fallback.to_string()) };
    let api = CliError::Api(ApiError::new(e.code, e.message.clone()));
    if api.exit_code() != exit::ERROR {
        api
    } else {
        CliError::JobFailed(format!("{} ({})", e.message, e.code))
    }
}

/// Classifies a local job: still running, finished successfully, or failed with the CLI error to report.
pub fn classify(job: &LocalJob) -> Progress {
    if job.server_state == Some(JobState::OutcomeUnknown) {
        let reason = job
            .error
            .as_ref()
            .map(|error| error.message.trim())
            .filter(|message| !message.is_empty())
            .unwrap_or("сервер не сообщил причину");
        return Progress::Failed(CliError::OutcomeUnknown(format!(
            "Результат недоступен через сервер: {reason}. Сохранение в выбранную папку не началось. Не запускайте повторную генерацию автоматически"
        )));
    }
    if job.active {
        return Progress::Running;
    }
    // A download that gave up leaves the job in phase `downloading` (inactive): decide by the
    // download state, whatever the phase.
    match job.download.state {
        DownloadState::Expired => {
            return Progress::Failed(CliError::Api(ApiError::new(
                ErrorCode::AssetExpired,
                "Генерация выполнена и оплачена, но срок хранения результата на сервере истёк",
            )));
        }
        DownloadState::Failed => {
            return Progress::Failed(CliError::Api(ApiError::new(
                ErrorCode::DownloadFailed,
                format!(
                    "Генерация выполнена и оплачена, но результат не скачан. Повторите: argolink download {}",
                    job.id
                ),
            )));
        }
        _ => {}
    }
    match job.phase {
        LocalPhase::Rejected => Progress::Failed(job_error(job.error.as_ref(), "Задача отклонена")),
        LocalPhase::Canceled => Progress::Failed(CliError::JobFailed("Задача отменена".into())),
        LocalPhase::Finished => match job.server_state {
            Some(JobState::Succeeded) if job.error.is_none() => match job.download.state {
                DownloadState::Done => Progress::Done,
                _ => Progress::Running,
            },
            Some(JobState::Canceled) => Progress::Failed(CliError::JobFailed("Задача отменена".into())),
            Some(JobState::Expired) => {
                Progress::Failed(job_error(job.error.as_ref(), "Задача просрочена: сервер не успел её выполнить"))
            }
            _ => Progress::Failed(job_error(job.error.as_ref(), "Генерация не удалась")),
        },
        _ => Progress::Running,
    }
}

/// One-line progress text, e.g. "выполняется 40% (осталось ~12 с)".
pub fn progress_text(job: &LocalJob) -> String {
    let mut s = format!("{} {}%", phase_text(job), job.progress);
    if let Some(eta) = job.eta_seconds {
        s.push_str(&format!(" (осталось ~{eta} с)"));
    }
    s
}

/// Polls the daemon until the job is finished. Progress goes to stderr (not with --json).
pub async fn follow_job(client: &DaemonClient, local_job_id: &str, show_progress: bool) -> Result<LocalJob, CliError> {
    let tty = std::io::stderr().is_terminal();
    let mut last = String::new();
    let result = loop {
        let job = client.job(local_job_id).await?;
        match classify(&job) {
            Progress::Done => break Ok(job),
            Progress::Failed(e) => break Err(e),
            Progress::Running => {
                if show_progress {
                    let text = progress_text(&job);
                    if text != last {
                        if tty {
                            eprint!("\r\x1b[2K{text}");
                        } else {
                            eprintln!("{text}");
                        }
                        last = text;
                    }
                }
                tokio::time::sleep(POLL_INTERVAL).await;
            }
        }
    };
    if show_progress && tty && !last.is_empty() {
        eprintln!();
    }
    result
}

// ---------------------------------------------------------------- results

/// First free `dir/stem.ext`, `dir/stem-1.ext`, ...
fn free_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut p = dir.join(format!("{stem}.{ext}"));
    let mut i = 1;
    while p.exists() {
        p = dir.join(format!("{stem}-{i}.{ext}"));
        i += 1;
    }
    p
}

/// Copies the downloaded results of a finished job from the daemon into `out`; returns the file paths.
pub async fn save_results(client: &DaemonClient, job: &LocalJob, out: &Path) -> Result<Vec<PathBuf>, CliError> {
    let io_err = |e: std::io::Error| CliError::Other(anyhow::anyhow!("не удалось создать каталог {}: {e}", out.display()));
    std::fs::create_dir_all(out).map_err(io_err)?;

    // The assistant entry of the job carries the result refs; walk the feed until it shows up.
    let mut entry = None;
    let mut after: Option<String> = None;
    loop {
        let page = client.events(&job.session_id, after.as_deref()).await?;
        if let Some(e) = page.entries.into_iter().rev().find(|e| e.id == job.entry_id) {
            entry = Some(e);
        }
        if !page.has_more {
            break;
        }
        after = Some(page.cursor);
    }
    let results = entry.and_then(|e| e.results).unwrap_or_default();
    if results.is_empty() {
        return Err(CliError::Other(anyhow::anyhow!("у задачи {} нет скачанных результатов", job.id)));
    }
    let mut files = Vec::new();
    for r in &results {
        let dest = free_path(out, &r.r#ref, ext_for_mime(&r.mime));
        client.save_asset(&job.session_id, &r.r#ref, &dest).await?;
        files.push(dest);
    }
    Ok(files)
}

/// `--json` shape of image/video/download.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateOutput {
    pub session_id: String,
    pub local_job_id: String,
    pub job_id: Option<String>,
    /// "submitted" (--no-wait) | "done".
    pub status: String,
    pub estimate: Option<String>,
    pub cost: Option<String>,
    pub files: Vec<String>,
}

pub fn print_files(files: &[PathBuf]) {
    for f in files {
        println!("{}", f.display());
    }
}

// ---------------------------------------------------------------- command

async fn ensure_session(client: &DaemonClient, explicit: Option<&str>) -> Result<String, CliError> {
    if let Some(id) = explicit {
        return Ok(id.to_string());
    }
    if let Some(s) = client.sessions().await?.items.into_iter().find(|s| s.title == SESSION_TITLE) {
        return Ok(s.id);
    }
    let created = client
        .create_session(&SessionCreateRequest { title: Some(SESSION_TITLE.to_string()), ..Default::default() })
        .await?;
    Ok(created.id)
}

pub async fn run(ctx: &Context, kind: Kind, args: Args) -> Result<(), CliError> {
    let cfg = Config::load_or_create(&ctx.config_dir)?;
    let client = DaemonClient::new(&cfg)?;
    client.require_running().await?;

    // Prefer the daemon's catalog (fresh from the server); fall back to the cache file / embedded one.
    let catalog = match client.catalog().await.ok().and_then(|c| Catalog::from_response(&c.catalog).ok()) {
        Some(c) => c,
        None => load_catalog(&ctx.config_dir)?,
    };
    let prepared = prepare(&catalog, kind, &args)?;
    let out = args.out.clone().unwrap_or_else(|| PathBuf::from("."));
    if !args.no_wait {
        std::fs::create_dir_all(&out)
            .map_err(|e| CliError::Usage(format!("Не удалось создать каталог {}: {e}", out.display())))?;
    }

    let estimate = crate::money::format(prepared.estimate_micros);
    if !ctx.json {
        eprintln!("Модель {}, оценка стоимости: {}", prepared.model, approx_usd(prepared.estimate_micros));
    }

    let session_id = ensure_session(&client, args.session.as_deref()).await?;
    let sent = client
        .send_message(
            &session_id,
            &SendRequest {
                prompt: prepared.prompt,
                model: prepared.model,
                params: Some(prepared.params),
                references: (!prepared.references.is_empty()).then_some(prepared.references),
                ..Default::default()
            },
        )
        .await?;

    if args.no_wait {
        if ctx.json {
            output::print_json(&GenerateOutput {
                session_id: sent.session_id,
                local_job_id: sent.local_job_id,
                job_id: None,
                status: "submitted".into(),
                estimate: Some(estimate),
                cost: None,
                files: vec![],
            });
        } else {
            println!("Задача отправлена: {}", sent.local_job_id);
            eprintln!("Состояние: argolink status {}; результат: argolink download {}", sent.local_job_id, sent.local_job_id);
        }
        return Ok(());
    }

    if !ctx.json {
        eprintln!("Задача {} отправлена. Ожидание можно прервать (Ctrl+C): задача продолжит выполняться в демоне.", sent.local_job_id);
    }
    let job = follow_job(&client, &sent.local_job_id, !ctx.json).await?;
    let files = save_results(&client, &job, &out).await?;
    if ctx.json {
        output::print_json(&GenerateOutput {
            session_id: job.session_id.clone(),
            local_job_id: job.id.clone(),
            job_id: job.server_job_id.clone(),
            status: "done".into(),
            estimate: job.estimate.clone().or(Some(estimate)),
            cost: job.cost.clone(),
            files: files.iter().map(|f| f.display().to_string()).collect(),
        });
    } else {
        if let Some(c) = &job.cost {
            eprintln!("Готово. Стоимость: {}", short_money_str(c));
        }
        print_files(&files);
    }
    Ok(())
}
