// Pure helpers: LocalJob -> assistant entry derivation (daemon.schema.json LocalJob mapping)
// and the runner-private state persisted next to a job.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::ErrorCode;
use crate::wire::{Asset, DownloadState, EntryStatus, JobState, LocalJob, LocalPhase};

/// Download state of one asset of a job.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AssetState {
    #[default]
    Pending,
    /// A transfer was running; after a crash it is reset to `Pending` (the `.part` file stays for Range resume).
    InProgress,
    Done,
    Failed,
}

/// Per-asset download bookkeeping.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AssetProgress {
    pub n: u32,
    pub state: AssetState,
    pub attempts: u32,
    pub bytes_done: u64,
    pub error: Option<String>,
    /// The asset as the server described it when the job succeeded. Later polls may list fewer
    /// assets (spool cleanup); a recorded asset missing there is expired, never silently skipped.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset: Option<Asset>,
}

/// Runner-private state of a local job (not part of the wire `LocalJob`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct JobRuntime {
    /// The accepted `SendRequest` as JSON (prompt, model, params, references) so the job can be
    /// re-submitted after a restart. Written by `create_send`.
    pub request: Option<Value>,
    /// Consecutive failed attempts of the current step (submit / poll).
    pub retries: u32,
    /// Do not act before this unix-ms instant (backoff). Mirrored in a column for `due_jobs`.
    pub next_attempt_at: Option<i64>,
    pub assets: Vec<AssetProgress>,
    /// The user entry written together with the job (`create_send`): the runner reads the stored
    /// references from it by id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_entry_id: Option<String>,
    /// Account the job belongs to (server user id), recorded at send time. The runner never talks to
    /// the server about this job under another account.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_user_id: Option<String>,
    /// Server the job belongs to (normalized URL), recorded at send time.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_server_url: Option<String>,
}

/// Account (server user id + server URL) a job runs under.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct JobOwner {
    pub user_id: String,
    pub server_url: String,
}

/// `LocalJob.active` per the contract: phase in (preparing, uploading, submitting, tracking)
/// or (downloading and download.state = downloading).
pub fn is_active(job: &LocalJob) -> bool {
    match job.phase {
        LocalPhase::Preparing | LocalPhase::Uploading | LocalPhase::Submitting | LocalPhase::Tracking => true,
        LocalPhase::Downloading => job.download.state == DownloadState::Downloading,
        LocalPhase::Finished | LocalPhase::Rejected | LocalPhase::Canceled => false,
    }
}

/// Entry status mapping of the `LocalJob` contract.
pub fn entry_status(job: &LocalJob) -> EntryStatus {
    match job.phase {
        LocalPhase::Rejected => return EntryStatus::Failed,
        LocalPhase::Canceled => return EntryStatus::Canceled,
        // The runner stopped following a job the server had not finished (lost access, other account).
        LocalPhase::Finished if job.error.is_some() && !job.server_state.is_some_and(JobState::is_terminal) => {
            return EntryStatus::Failed;
        }
        _ => {}
    }
    match job.server_state {
        Some(JobState::Failed | JobState::Expired) => EntryStatus::Failed,
        Some(JobState::Canceled) => EntryStatus::Canceled,
        Some(JobState::OutcomeUnknown) => EntryStatus::Unknown,
        Some(JobState::Succeeded) => match job.download.state {
            DownloadState::Done | DownloadState::Failed | DownloadState::Expired => EntryStatus::Done,
            DownloadState::None | DownloadState::Downloading => EntryStatus::Running,
        },
        Some(JobState::Pending) => EntryStatus::Running,
        Some(JobState::Queued | JobState::Submitting) | None => match job.phase {
            LocalPhase::Preparing | LocalPhase::Uploading | LocalPhase::Submitting | LocalPhase::Tracking => {
                EntryStatus::Queued
            }
            LocalPhase::Downloading => EntryStatus::Running,
            // Finished without any server state: nothing succeeded.
            LocalPhase::Finished | LocalPhase::Rejected | LocalPhase::Canceled => EntryStatus::Failed,
        },
    }
}

fn set<T: Serialize>(body: &mut Map<String, Value>, key: &str, value: Option<T>) {
    match value {
        Some(v) => {
            body.insert(key.to_string(), serde_json::to_value(v).unwrap_or(Value::Null));
        }
        None => {
            body.remove(key);
        }
    }
}

/// Error shown on the assistant entry: the job error, or a download problem of a paid job.
fn entry_error(job: &LocalJob) -> Option<(ErrorCode, String)> {
    if let Some(e) = &job.error {
        return Some((e.code, e.message.clone()));
    }
    match job.download.state {
        DownloadState::Failed => Some(match &job.download.error {
            Some(e) => (e.code, e.message.clone()),
            None => (ErrorCode::DownloadFailed, "Не удалось скачать результат".to_string()),
        }),
        DownloadState::Expired => Some(match &job.download.error {
            Some(e) => (e.code, e.message.clone()),
            None => (ErrorCode::AssetExpired, "Срок хранения результата на сервере истёк".to_string()),
        }),
        _ => None,
    }
}

/// Writes the job-derived fields into an assistant entry body (camelCase JSON, no id/seq).
/// Fields owned by the runner through `EntryPatch` (results, ...) are not touched here.
pub fn apply_job(body: &mut Map<String, Value>, job: &LocalJob) {
    set(body, "localJobId", Some(&job.id));
    set(body, "jobId", job.server_job_id.as_ref());
    set(body, "kind", Some(job.kind));
    set(body, "status", Some(entry_status(job)));
    set(body, "progress", Some(job.progress));
    set(body, "etaSeconds", job.eta_seconds);
    set(body, "estimate", job.estimate.as_ref());
    set(body, "cost", job.cost.as_ref());
    set(body, "downloadState", Some(job.download.state));
    let err = entry_error(job);
    set(body, "errorCode", err.as_ref().map(|(c, _)| *c));
    set(body, "errorMessage", err.as_ref().map(|(_, m)| m));
}

/// Merges `fields` into `body`: `null` removes a key; id, seq and ts are never patched.
pub fn apply_patch(body: &mut Map<String, Value>, fields: &Map<String, Value>) {
    for (k, v) in fields {
        if matches!(k.as_str(), "id" | "seq" | "ts") {
            continue;
        }
        if v.is_null() {
            body.remove(k);
        } else {
            body.insert(k.clone(), v.clone());
        }
    }
}
