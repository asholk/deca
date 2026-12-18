// argolink jobs [--active] | argolink jobs --remote [--since D] [--until D] [--model M] [--grep T] [--limit N] [--all].
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::Path;

use chrono::{DateTime, NaiveDate, SecondsFormat, Utc};
use serde::Serialize;

use super::Context;
use super::daemon_client::{DaemonClient, fetch_usage};
use crate::error::CliError;
use crate::output::{self, render_table, short_money_str};
use crate::wire::{DownloadState, JobState, JobsQuery, LocalJob, LocalPhase, UsageItem, UsageListResponse, UsageQuery};

/// Rows printed by `--remote` when neither `--limit` nor `--all` is given.
pub const DEFAULT_REMOTE_LIMIT: usize = 100;
/// Page size of the paginated `GET /api/usage` requests.
pub const USAGE_PAGE_SIZE: u32 = 100;
/// Start of the period when `--since` is omitted.
pub const DEFAULT_SINCE: &str = "2000-01-01T00:00:00Z";
/// Prompt preview width in the remote table.
const PROMPT_WIDTH: usize = 60;

#[derive(Debug, Default, clap::Args)]
pub struct Args {
    /// Только выполняющиеся задачи (локальные задачи демона).
    #[arg(long, conflicts_with = "remote")]
    pub active: bool,
    /// Показать задачи пользователя, хранящиеся на сервере (в том числе старые).
    #[arg(long)]
    pub remote: bool,
    /// С какой даты (включительно), ГГГГ-ММ-ДД. Только с --remote.
    #[arg(long, value_name = "YYYY-MM-DD", requires = "remote")]
    pub since: Option<String>,
    /// По какую дату (включительно), ГГГГ-ММ-ДД. Только с --remote.
    #[arg(long, value_name = "YYYY-MM-DD", requires = "remote")]
    pub until: Option<String>,
    /// Только задачи этой модели (точное совпадение без учёта регистра). Только с --remote.
    #[arg(long, value_name = "MODEL", requires = "remote")]
    pub model: Option<String>,
    /// Только задачи, в запросе которых есть этот текст (без учёта регистра). Только с --remote.
    #[arg(long, value_name = "TEXT", requires = "remote")]
    pub grep: Option<String>,
    /// Сколько задач показать (по умолчанию 100). Только с --remote.
    #[arg(long, value_name = "N", requires = "remote", conflicts_with = "all", value_parser = clap::value_parser!(u32).range(1..))]
    pub limit: Option<u32>,
    /// Показать все найденные задачи без ограничения. Только с --remote.
    #[arg(long, requires = "remote")]
    pub all: bool,
}

/// Short Russian state of a local job for tables and progress lines.
pub fn phase_text(job: &LocalJob) -> String {
    match job.phase {
        LocalPhase::Preparing => "подготовка".into(),
        LocalPhase::Uploading => "загрузка референсов".into(),
        LocalPhase::Submitting => "отправка".into(),
        LocalPhase::Tracking => match job.server_state {
            Some(JobState::Queued) | Some(JobState::Submitting) | None => "в очереди".into(),
            Some(JobState::Pending) => "выполняется".into(),
            Some(other) => server_state_text(other).into(),
        },
        LocalPhase::Downloading => "скачивание".into(),
        LocalPhase::Finished => match job.server_state {
            Some(JobState::Succeeded) => match job.download.state {
                DownloadState::Failed => "готово, не скачано".into(),
                DownloadState::Expired => "готово, срок хранения истёк".into(),
                _ => "готово".into(),
            },
            Some(other) => server_state_text(other).into(),
            None => "завершена".into(),
        },
        LocalPhase::Rejected => "отклонена".into(),
        LocalPhase::Canceled => "отменена".into(),
    }
}

fn server_state_text(s: JobState) -> &'static str {
    match s {
        JobState::Queued => "в очереди",
        JobState::Submitting => "отправка",
        JobState::Pending => "выполняется",
        JobState::Succeeded => "готово",
        JobState::Failed => "ошибка",
        JobState::Expired => "просрочена",
        JobState::Canceled => "отменена",
        JobState::OutcomeUnknown => "результат неизвестен",
    }
}

fn cost_text(job: &LocalJob) -> String {
    match (&job.cost, &job.estimate) {
        (Some(c), _) => short_money_str(c),
        (None, Some(e)) => format!("≈ {}", short_money_str(e)),
        (None, None) => "—".into(),
    }
}

/// Table of local jobs.
pub fn render(jobs: &[LocalJob]) -> String {
    let rows: Vec<Vec<String>> = jobs
        .iter()
        .map(|j| {
            vec![
                j.id.clone(),
                j.server_job_id.clone().unwrap_or_else(|| "—".into()),
                j.model.clone(),
                phase_text(j),
                format!("{}%", j.progress),
                cost_text(j),
                j.created_at.clone(),
            ]
        })
        .collect();
    render_table(&["ЗАДАЧА", "СЕРВЕР", "МОДЕЛЬ", "СОСТОЯНИЕ", "ХОД", "СТОИМОСТЬ", "СОЗДАНА"], &rows)
}

// ---------------------------------------------------------------- remote jobs (server side)

/// Usage errors that clap cannot see when `Args` is built programmatically.
pub fn validate(args: &Args) -> Result<(), CliError> {
    if !args.remote {
        let used = [
            ("--since", args.since.is_some()),
            ("--until", args.until.is_some()),
            ("--model", args.model.is_some()),
            ("--grep", args.grep.is_some()),
            ("--limit", args.limit.is_some()),
            ("--all", args.all),
        ];
        if let Some((flag, _)) = used.iter().find(|(_, set)| *set) {
            return Err(CliError::Usage(format!("Флаг {flag} работает только вместе с --remote")));
        }
        return Ok(());
    }
    if args.active {
        return Err(CliError::Usage("--active относится к локальным задачам и несовместим с --remote".into()));
    }
    if args.all && args.limit.is_some() {
        return Err(CliError::Usage("--all и --limit несовместимы".into()));
    }
    if args.limit == Some(0) {
        return Err(CliError::Usage("--limit должен быть не меньше 1".into()));
    }
    Ok(())
}

/// Strict `YYYY-MM-DD` calendar date; `flag` names the option in the error message.
pub fn parse_date(flag: &str, s: &str) -> Result<NaiveDate, CliError> {
    let b = s.as_bytes();
    let shape_ok =
        b.len() == 10 && b[4] == b'-' && b[7] == b'-' && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit());
    if !shape_ok {
        return Err(CliError::Usage(format!("Некорректная дата {flag} «{s}»: ожидается формат ГГГГ-ММ-ДД, например 2026-10-31")));
    }
    NaiveDate::parse_from_str(s, "%Y-%m-%d")
        .map_err(|_| CliError::Usage(format!("Некорректная дата {flag} «{s}»: такого дня нет в календаре")))
}

fn day_start(d: NaiveDate) -> DateTime<Utc> {
    d.and_hms_opt(0, 0, 0).expect("midnight is valid").and_utc()
}

fn ts(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// Explicit `(from, to)` timestamps for `GET /api/usage` so the server never defaults to the current month.
///
/// `since` defaults to 2000-01-01T00:00:00Z, `until` to `now`; a given `until` day is inclusive, so it becomes
/// the next day 00:00 UTC.
pub fn date_range(since: Option<&str>, until: Option<&str>, now: DateTime<Utc>) -> Result<(String, String), CliError> {
    let since_day = since.map(|s| parse_date("--since", s)).transpose()?;
    let until_day = until.map(|s| parse_date("--until", s)).transpose()?;
    let (from, from_text) = match since_day {
        Some(d) => (day_start(d), ts(day_start(d))),
        None => (DEFAULT_SINCE.parse::<DateTime<Utc>>().expect("constant is valid RFC3339"), DEFAULT_SINCE.to_string()),
    };
    let (to, to_text) = match until_day {
        Some(d) => {
            let next = d.succ_opt().ok_or_else(|| CliError::Usage(format!("Некорректная дата --until «{d}»: слишком далёкая дата")))?;
            (day_start(next), ts(day_start(next)))
        }
        None => (now, now.to_rfc3339_opts(SecondsFormat::Millis, true)),
    };
    if from >= to {
        return Err(CliError::Usage(match (since, until) {
            (Some(s), Some(u)) => format!("--since ({s}) позже --until ({u})"),
            _ => format!("Период пуст: начало {from_text} позже конца {to_text}"),
        }));
    }
    Ok((from_text, to_text))
}

/// Client-side filters of remote rows.
#[derive(Debug, Clone, Default)]
pub struct RemoteFilter {
    model: Option<String>,
    grep: Option<String>,
}

impl RemoteFilter {
    pub fn new(model: Option<&str>, grep: Option<&str>) -> Self {
        RemoteFilter { model: model.map(|m| m.trim().to_lowercase()), grep: grep.map(str::to_lowercase) }
    }

    /// `model`: exact, case-insensitive; `grep`: case-insensitive substring of the (server-truncated) prompt.
    pub fn matches(&self, item: &UsageItem) -> bool {
        if let Some(m) = &self.model {
            if item.model.to_lowercase() != *m {
                return false;
            }
        }
        if let Some(g) = &self.grep {
            match &item.prompt {
                Some(p) if p.to_lowercase().contains(g.as_str()) => {}
                _ => return false,
            }
        }
        true
    }
}

/// Matching rows plus whether the limit cut the traversal short.
#[derive(Debug, Clone, Default)]
pub struct Collected {
    pub items: Vec<UsageItem>,
    pub truncated: bool,
}

/// Pages through `/api/usage` (newest first) with `fetch` until `limit` matches are collected or the cursor ends.
///
/// `truncated` is set when the limit was reached and more data may exist (another matching row on the page or
/// a `next_cursor`). A repeated cursor is an error: it would loop forever.
pub async fn collect_remote<F, Fut>(
    mut fetch: F,
    from: &str,
    to: &str,
    filter: &RemoteFilter,
    limit: Option<usize>,
) -> Result<Collected, CliError>
where
    F: FnMut(UsageQuery) -> Fut,
    Fut: Future<Output = Result<UsageListResponse, CliError>>,
{
    let mut out = Collected::default();
    let mut cursor: Option<String> = None;
    let mut seen: HashSet<String> = HashSet::new();
    loop {
        let q = UsageQuery {
            month: None,
            from: Some(from.to_string()),
            to: Some(to.to_string()),
            cursor: cursor.clone(),
            limit: Some(USAGE_PAGE_SIZE),
        };
        let page = fetch(q).await?;
        for item in page.items {
            if !filter.matches(&item) {
                continue;
            }
            if limit.is_some_and(|l| out.items.len() >= l) {
                out.truncated = true;
                return Ok(out);
            }
            out.items.push(item);
        }
        let Some(next) = page.next_cursor else { return Ok(out) };
        if limit.is_some_and(|l| out.items.len() >= l) {
            out.truncated = true;
            return Ok(out);
        }
        if !seen.insert(next.clone()) {
            return Err(CliError::Other(anyhow::anyhow!("сервер вернул повторяющийся курсор постраничного списка задач")));
        }
        cursor = Some(next);
    }
}

/// `GET /api/jobs` of the daemon returns at most this many (newest) local jobs.
pub const DAEMON_JOBS_LIMIT: usize = 500;

/// Server job id -> local job id (`lj_...`) of the daemon; `None` when the daemon does not answer.
///
/// When the daemon's job list is full (older jobs may have been cut off), the session feeds are scanned as well:
/// their assistant entries carry both ids.
pub async fn fetch_local_index(dir: &Path) -> Option<HashMap<String, String>> {
    let client = DaemonClient::from_dir(dir).ok()?;
    let list = client.jobs(&JobsQuery::default()).await.ok()?;
    let full = list.items.len() >= DAEMON_JOBS_LIMIT;
    let mut index: HashMap<String, String> = list.items.into_iter().filter_map(|j| j.server_job_id.map(|s| (s, j.id))).collect();
    if full {
        if let Ok(extra) = super::inputs::session_job_index(&client).await {
            for (server, local) in extra {
                index.entry(server).or_insert(local);
            }
        }
    }
    Some(index)
}

/// One `--remote` row: the server item plus the local-inputs marker.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRow {
    #[serde(flatten)]
    pub item: UsageItem,
    /// Local job (`lj_...`) of this server job, when the daemon knows it.
    pub local_job_id: Option<String>,
    /// `Some(true)`: the daemon knows the job (inputs are stored locally); `Some(false)`: it does not;
    /// `None`: the daemon is not running, so unknown.
    pub inputs_local: Option<bool>,
}

/// JSON shape of `jobs --remote --json`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteList {
    pub items: Vec<RemoteRow>,
    pub truncated: bool,
}

pub fn mark_rows(items: Vec<UsageItem>, local: Option<&HashMap<String, String>>) -> Vec<RemoteRow> {
    items
        .into_iter()
        .map(|item| {
            let local_job_id = local.and_then(|m| m.get(&item.job_id).cloned());
            let inputs_local = local.map(|_| local_job_id.is_some());
            RemoteRow { item, local_job_id, inputs_local }
        })
        .collect()
}

/// Single-line prompt cut to `PROMPT_WIDTH` characters.
pub fn prompt_preview(prompt: Option<&str>) -> String {
    let one_line = prompt.unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() > PROMPT_WIDTH {
        let cut: String = one_line.chars().take(PROMPT_WIDTH - 1).collect();
        format!("{cut}…")
    } else {
        one_line
    }
}

fn remote_cost_text(item: &UsageItem) -> String {
    match (&item.cost, &item.hold) {
        (Some(c), _) => short_money_str(c),
        (None, Some(h)) => format!("≈ {}", short_money_str(h)),
        (None, None) if !item.estimate.is_empty() => format!("≈ {}", short_money_str(&item.estimate)),
        _ => "—".into(),
    }
}

pub fn inputs_text(inputs_local: Option<bool>) -> &'static str {
    match inputs_local {
        Some(true) => "есть",
        Some(false) => "—",
        None => "?",
    }
}

/// Table of remote jobs (+ the truncation hint).
pub fn render_remote(rows: &[RemoteRow], truncated: bool) -> String {
    let table: Vec<Vec<String>> = rows
        .iter()
        .map(|r| {
            vec![
                r.item.job_id.clone(),
                r.item.created_at.clone(),
                r.item.model.clone(),
                server_state_text(r.item.state).into(),
                remote_cost_text(&r.item),
                inputs_text(r.inputs_local).into(),
                prompt_preview(r.item.prompt.as_deref()),
            ]
        })
        .collect();
    let mut out = render_table(&["ЗАДАЧА", "СОЗДАНА", "МОДЕЛЬ", "СОСТОЯНИЕ", "СТОИМОСТЬ", "ВХОДЫ", "ЗАПРОС"], &table);
    if truncated {
        out.push_str(&format!("\nПоказаны первые {}; добавьте --all или --limit.", rows.len()));
    }
    out
}

async fn run_remote(ctx: &Context, args: &Args) -> Result<(), CliError> {
    let (from, to) = date_range(args.since.as_deref(), args.until.as_deref(), Utc::now())?;
    let filter = RemoteFilter::new(args.model.as_deref(), args.grep.as_deref());
    let limit = if args.all { None } else { Some(args.limit.map_or(DEFAULT_REMOTE_LIMIT, |l| l as usize)) };
    let dir = &ctx.config_dir;
    let collected = collect_remote(|q| async move { fetch_usage(dir, &q).await }, &from, &to, &filter, limit).await?;
    let local = fetch_local_index(dir).await;
    let rows = mark_rows(collected.items, local.as_ref());
    if ctx.json {
        output::print_json(&RemoteList { items: rows, truncated: collected.truncated });
    } else if rows.is_empty() {
        println!("Задач на сервере не найдено.");
    } else {
        println!("{}", render_remote(&rows, collected.truncated));
    }
    Ok(())
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    validate(&args)?;
    if args.remote {
        return run_remote(ctx, &args).await;
    }
    let client = DaemonClient::from_dir(&ctx.config_dir)?;
    client.require_running().await?;
    let list = client.jobs(&JobsQuery { session_id: None, active: args.active.then_some(true) }).await?;
    if ctx.json {
        output::print_json(&list);
    } else if list.items.is_empty() {
        println!("{}", if args.active { "Активных задач нет." } else { "Задач пока нет." });
    } else {
        println!("{}", render(&list.items));
    }
    Ok(())
}
