// Serde structs mirroring contracts/common.schema.json, contracts/server.schema.json and
// contracts/daemon.schema.json (field names: camelCase on the wire, snake_case here).
//
// Conventions:
// - money is a `String` (`Money`, always 6 fractional digits in responses); parse with `crate::money::parse`;
// - RFC3339 timestamps are `String` (`Timestamp`); `Entry.ts` is `i64` unix milliseconds;
// - ids, mime types, hashes are plain `String`s (validated by the producer);
// - optional contract fields are `Option<_>` with `skip_serializing_if`; required-but-nullable fields are
//   `Option<_>` that serialize as `null`;
// - closed enums of the contract are Rust enums (`JobKind`, `JobState`, `LocalPhase`, ...);
// - types are lenient on input (unknown fields are ignored) except where the contract allows extras
//   (`CatalogResponse`, `CatalogModelRef`), which keep them in `extra`.
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};

use crate::error::ErrorCode;

/// Decimal USD string (contract `Money`).
pub type Money = String;
/// RFC3339 UTC timestamp string (contract `Timestamp`).
pub type Timestamp = String;
/// Free-form JSON object (contract `JsonObject` / `JobParams`).
pub type JsonObject = Map<String, Value>;

/// Helper for fields that are optional AND nullable where the difference matters
/// (`None` = absent, `Some(None)` = explicit `null`).
mod double_option {
    use super::*;

    pub fn deserialize<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
    where
        D: Deserializer<'de>,
        T: Deserialize<'de>,
    {
        Option::<T>::deserialize(d).map(Some)
    }
}

/// Declares a string-valued enum with `as_str()` and `Display`.
macro_rules! str_enum {
    ($(#[$meta:meta])* $name:ident { $($(#[$vmeta:meta])* $variant:ident => $s:literal),* $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $name {
            $($(#[$vmeta])* #[serde(rename = $s)] $variant),*
        }

        impl $name {
            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $s),* }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }
    };
}

// ------------------------------------------------------------------ enums

str_enum!(
    /// `JobKind` / `AssetKind`.
    JobKind { Image => "image", Video => "video" }
);

// The enum is declared by `str_enum!` (no `#[default]` slot), so the impl stays manual.
#[allow(clippy::derivable_impls)]
impl Default for JobKind {
    fn default() -> Self {
        JobKind::Image
    }
}

/// `AssetKind` has the same values as `JobKind`.
pub type AssetKind = JobKind;

str_enum!(
    /// Server job state.
    JobState {
        Queued => "queued",
        Submitting => "submitting",
        Pending => "pending",
        Succeeded => "succeeded",
        Failed => "failed",
        Expired => "expired",
        Canceled => "canceled",
        OutcomeUnknown => "outcome_unknown",
    }
);

// The enum is declared by `str_enum!` (no `#[default]` slot), so the impl stays manual.
#[allow(clippy::derivable_impls)]
impl Default for JobState {
    fn default() -> Self {
        JobState::Queued
    }
}

impl JobState {
    /// succeeded | failed | expired | canceled | outcome_unknown.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            JobState::Succeeded | JobState::Failed | JobState::Expired | JobState::Canceled | JobState::OutcomeUnknown
        )
    }
}

str_enum!(
    /// `AuthClientKind`.
    AuthClientKind { Plugin => "plugin", Admin => "admin", Cli => "cli", Device => "device" }
);

str_enum!(
    /// Role of a chat entry.
    EntryRole { User => "user", Assistant => "assistant", Error => "error" }
);

// The enum is declared by `str_enum!` (no `#[default]` slot), so the impl stays manual.
#[allow(clippy::derivable_impls)]
impl Default for EntryRole {
    fn default() -> Self {
        EntryRole::User
    }
}

str_enum!(
    /// Chat entry status (same enum as the .argochat message status).
    EntryStatus {
        Queued => "queued",
        Running => "running",
        Done => "done",
        Failed => "failed",
        Canceled => "canceled",
        Unknown => "unknown",
    }
);

str_enum!(
    /// Phase of a daemon-local job.
    LocalPhase {
        Preparing => "preparing",
        Uploading => "uploading",
        Submitting => "submitting",
        Tracking => "tracking",
        Downloading => "downloading",
        Finished => "finished",
        Rejected => "rejected",
        Canceled => "canceled",
    }
);

// The enum is declared by `str_enum!` (no `#[default]` slot), so the impl stays manual.
#[allow(clippy::derivable_impls)]
impl Default for LocalPhase {
    fn default() -> Self {
        LocalPhase::Preparing
    }
}

str_enum!(
    /// Download state of a daemon-local job.
    DownloadState {
        None => "none",
        Downloading => "downloading",
        Done => "done",
        Failed => "failed",
        Expired => "expired",
    }
);

// The enum is declared by `str_enum!` (no `#[default]` slot), so the impl stays manual.
#[allow(clippy::derivable_impls)]
impl Default for DownloadState {
    fn default() -> Self {
        DownloadState::None
    }
}

// ------------------------------------------------------------------ common

/// Body of a non-2xx response (`ErrorEnvelope.error`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorBody {
    pub code: ErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<JsonObject>,
}

/// common ErrorEnvelope.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEnvelope {
    pub error: ErrorBody,
}

/// Error stored in a job / local job / chat entry (common `JobError`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<JsonObject>,
}

/// common OkResponse (`{ "ok": true }`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OkResponse {
    pub ok: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserSummary {
    pub id: String,
    pub email: String,
    pub name: String,
}

// ------------------------------------------------------------------ server: health / auth

/// GET /health of the gateway server.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerHealth {
    pub ok: bool,
    pub version: String,
    pub time: Timestamp,
}

/// Query of GET /auth/start.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStartQuery {
    pub state: String,
    pub challenge: String,
    /// plugin | admin | cli.
    pub client: AuthClientKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
}

/// Query of GET /callback received by the CLI loopback listener (and `AuthCallbackQuery` of the server).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthCallbackQuery {
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(flatten)]
    pub extra: JsonObject,
}

/// POST /auth/token request.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenRequest {
    pub code: String,
    pub verifier: String,
}

/// POST /auth/refresh and /auth/logout request.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshRequest {
    pub refresh_token: String,
}

/// POST /auth/device request.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRequest {
    pub machine_id: String,
    pub hostname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenResponse {
    /// Always "Bearer".
    pub token_type: String,
    pub access_token: String,
    /// Access token lifetime in seconds.
    pub expires_in: u64,
    pub refresh_token: String,
    pub refresh_expires_at: Timestamp,
    pub session_id: String,
    pub session_kind: AuthClientKind,
    pub user: UserSummary,
    pub is_admin: bool,
}

// ------------------------------------------------------------------ server: user API

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserCompany {
    pub id: String,
    pub name: String,
    pub archived: bool,
    pub has_key: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetSummary {
    /// Always "USD".
    pub currency: String,
    pub company_balance: Money,
    pub company_held: Money,
    pub company_available: Money,
    /// YYYY-MM (UTC).
    pub month: String,
    pub month_resets_at: Timestamp,
    pub monthly_limit: Option<Money>,
    pub month_spent: Money,
    pub month_held: Money,
    pub month_remaining: Option<Money>,
    pub can_spend_up_to: Money,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeResponse {
    pub user: UserSummary,
    pub is_admin: bool,
    pub company: Option<UserCompany>,
    pub budget: Option<BudgetSummary>,
    pub can_generate: bool,
    /// no_company | company_archived | no_company_key | user_disabled | null.
    pub blocked_reason: Option<String>,
    pub server_time: Timestamp,
}

/// Minimal view of a catalog model inside `CatalogResponse` (full entry kept in `extra`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModelRef {
    pub id: String,
    pub kind: JobKind,
    #[serde(flatten)]
    pub extra: JsonObject,
}

/// GET /api/catalog: body of catalog/models.json plus `version` (unknown fields preserved).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogResponse {
    pub version: String,
    pub models: Vec<CatalogModelRef>,
    #[serde(flatten)]
    pub extra: JsonObject,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteRequest {
    pub model: String,
    pub params: JsonObject,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_version: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteLine {
    pub label: String,
    pub amount: Money,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuoteResponse {
    pub model: String,
    pub kind: JobKind,
    pub catalog_version: String,
    pub estimate: Money,
    pub breakdown: Vec<QuoteLine>,
    pub can_afford: bool,
    /// no_company | company_archived | no_company_key | insufficient_balance | monthly_limit_exceeded | null.
    pub blocked_by: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upload {
    pub id: String,
    /// "upload:<id>" reference to put into job params.
    #[serde(rename = "ref")]
    pub r#ref: String,
    pub mime: String,
    pub bytes: u64,
    pub sha256: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub created_at: Timestamp,
    pub expires_at: Timestamp,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobClientRef {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_job_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSubmitRequest {
    pub model: String,
    pub params: JsonObject,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<JobClientRef>,
}

/// Body of `POST /api/jobs/cancel-by-key`: the submit body plus the Idempotency-Key it was sent with.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobCancelByKeyRequest {
    pub idempotency_key: String,
    pub model: String,
    pub params: JsonObject,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<JobClientRef>,
}

impl JobCancelByKeyRequest {
    pub fn new(req: &JobSubmitRequest, idempotency_key: &str) -> Self {
        JobCancelByKeyRequest {
            idempotency_key: idempotency_key.to_string(),
            model: req.model.clone(),
            params: req.params.clone(),
            catalog_version: req.catalog_version.clone(),
            client: req.client.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    /// 0-based index.
    pub n: u32,
    pub kind: AssetKind,
    pub mime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    pub bytes: u64,
    pub sha256: String,
    pub expires_at: Timestamp,
    /// Relative download path (`/api/jobs/<id>/assets/<n>`).
    pub url: String,
}

/// Admin resolution of an outcome_unknown job.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResolution {
    /// settle | release.
    pub action: String,
    pub cost: Money,
    pub reason: String,
    pub by: String,
    pub at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub user_id: String,
    pub company_id: String,
    pub model: String,
    pub kind: JobKind,
    pub params: JsonObject,
    pub prompt: Option<String>,
    pub state: JobState,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub submitted_at: Option<Timestamp>,
    pub finished_at: Option<Timestamp>,
    /// 0..=100.
    pub progress: u32,
    pub eta_seconds: Option<u64>,
    pub estimate: Money,
    pub hold: Option<Money>,
    pub cost: Option<Money>,
    pub assets: Vec<Asset>,
    pub error: Option<JobError>,
    pub acked_at: Option<Timestamp>,
    pub resolution: Option<JobResolution>,
    pub client: Option<JobClientRef>,
}

/// Query of GET /api/jobs.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobListQuery {
    /// Comma-separated list of states.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<JobKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobListResponse {
    pub items: Vec<Job>,
    pub next_cursor: Option<String>,
}

/// POST /api/jobs/:id/ack request body (`{}`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckRequest {}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckResponse {
    pub ok: bool,
    pub acked_at: Timestamp,
    pub purge_after: Option<Timestamp>,
}

/// Query of GET /api/usage (`month` XOR `from`/`to`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub month: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageItem {
    pub job_id: String,
    pub user_id: String,
    pub company_id: String,
    pub model: String,
    pub kind: JobKind,
    pub state: JobState,
    pub prompt: Option<String>,
    pub created_at: Timestamp,
    pub finished_at: Option<Timestamp>,
    pub estimate: Money,
    pub hold: Option<Money>,
    pub cost: Option<Money>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    pub count: u64,
    pub cost: Money,
    pub held: Money,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageListResponse {
    pub items: Vec<UsageItem>,
    pub next_cursor: Option<String>,
    pub totals: UsageTotals,
}

// ------------------------------------------------------------------ daemon API

/// GET /health of the daemon (`Health` of daemon.schema.json).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonHealth {
    pub ok: bool,
    pub version: String,
    /// Always 1.
    pub api_version: u32,
    pub pid: u32,
    pub machine_id: String,
    pub hostname: String,
    pub signed_in: bool,
    pub user: Option<UserSummary>,
    pub server_url: Option<String>,
}

/// `lastError` of `AuthStatus`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthLastError {
    pub code: ErrorCode,
    pub message: String,
    pub at: Timestamp,
}

/// DaemonAuthStatus of daemon.schema.json.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub signed_in: bool,
    pub user: Option<UserSummary>,
    pub server_url: Option<String>,
    pub session_id: Option<String>,
    pub since: Option<Timestamp>,
    pub last_error: Option<AuthLastError>,
}

/// POST /api/auth body (`AuthHandoverRequest`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthHandOverRequest {
    pub server_url: String,
    pub access_token: String,
}

/// Query of DELETE /api/auth.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignOutQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogCached {
    pub catalog: CatalogResponse,
    pub fetched_at: Timestamp,
    pub stale: bool,
}

/// `SessionDefaults`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDefaults {
    pub model: Option<String>,
    pub params: JsonObject,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: String,
    pub title: String,
    pub project_name: Option<String>,
    pub defaults: SessionDefaults,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub entry_count: u64,
    pub active_jobs: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionList {
    pub items: Vec<SessionInfo>,
}

/// POST /api/sessions. `project_name`: `None` = absent, `Some(None)` = explicit null.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCreateRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize", skip_serializing_if = "Option::is_none")]
    pub project_name: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defaults: Option<SessionDefaults>,
}

/// PATCH /api/sessions/:id. `project_name`: `None` = keep, `Some(None)` = clear.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionUpdateRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, deserialize_with = "double_option::deserialize", skip_serializing_if = "Option::is_none")]
    pub project_name: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defaults: Option<SessionDefaults>,
}

/// Query of DELETE /api/sessions/:id.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDeleteQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delete_assets: Option<bool>,
}

/// Reference image of a send request: either `path` (local file, loopback only) or `data` (base64) + `mime`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendReference {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Catalog parameter that receives this reference ("images", "start_image", "end_image", "image",
    /// "reference_images", ...). Absent: the first reference goes to the model's single-image
    /// (first-frame) field if params lack it, the rest to its `image[]` field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    pub prompt: String,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<JsonObject>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<SendReference>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_request_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catalog_version: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResponse {
    pub session_id: String,
    pub user_entry_id: String,
    pub assistant_entry_id: String,
    pub local_job_id: String,
    pub replayed: bool,
}

/// Query of GET /api/sessions/:id/events.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryReference {
    pub name: String,
    pub mime: String,
    pub vault_path: Option<String>,
    /// Opaque asset ref ("ref-<sha16>").
    #[serde(rename = "ref")]
    pub r#ref: String,
    /// Catalog parameter that received this reference (resolved by the daemon at send time).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryResult {
    /// Opaque asset ref ("<serverJobId>-<n>").
    #[serde(rename = "ref")]
    pub r#ref: String,
    pub n: u32,
    pub kind: AssetKind,
    pub mime: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    pub bytes: u64,
    pub sha256: String,
}

/// Chat entry. `id`/`seq` default when missing so a stored body without them still parses.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub seq: u64,
    pub role: EntryRole,
    /// Unix milliseconds.
    pub ts: i64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub params: Option<JsonObject>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<Vec<EntryReference>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_job_id: Option<String>,
    /// role assistant: id of the user entry whose send started the job.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_entry_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub job_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<JobKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<EntryStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<u32>,
    /// Absent or null = unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eta_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimate: Option<Money>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<Money>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub results: Option<Vec<EntryResult>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_state: Option<DownloadState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<ErrorCode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventsPage {
    pub session_id: String,
    pub session: SessionInfo,
    pub entries: Vec<Entry>,
    pub cursor: String,
    pub has_more: bool,
    pub reset: bool,
}

/// `download` of `LocalJob`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalDownload {
    pub state: DownloadState,
    pub done: u64,
    pub total: u64,
    pub attempts: u32,
    pub error: Option<JobError>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalJob {
    pub id: String,
    pub session_id: String,
    pub entry_id: String,
    pub server_job_id: Option<String>,
    pub model: String,
    pub kind: JobKind,
    pub phase: LocalPhase,
    pub server_state: Option<JobState>,
    pub active: bool,
    pub progress: u32,
    pub eta_seconds: Option<u64>,
    pub estimate: Option<Money>,
    pub cost: Option<Money>,
    pub download: LocalDownload,
    pub error: Option<JobError>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

/// Query of GET /api/jobs of the daemon.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobsQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active: Option<bool>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalJobList {
    pub items: Vec<LocalJob>,
}

/// `Settings` of the daemon.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSettings {
    pub allow_remote: bool,
    pub bind: String,
    pub port: u16,
    pub server_url: Option<String>,
    pub assets_dir: String,
    pub version: String,
    /// Actual listen address ("127.0.0.1:47851").
    pub listening: String,
}

/// `SettingsUpdate` (PUT /api/settings).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSettingsUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_remote: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonSettingsUpdateResponse {
    pub settings: DaemonSettings,
    pub restart_required: bool,
}

/// Query of the /ws upgrade.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// Server -> client push messages of /ws.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
pub enum WsMessage {
    #[serde(rename = "hello")]
    Hello { version: String, machine_id: String },
    #[serde(rename = "session.changed")]
    SessionChanged {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        deleted: Option<bool>,
    },
    #[serde(rename = "job.changed")]
    JobChanged { job: LocalJob },
    #[serde(rename = "auth.changed")]
    AuthChanged { status: AuthStatus },
}
