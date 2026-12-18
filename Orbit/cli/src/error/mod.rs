// Error types shared by the CLI and the daemon.
// ErrorCode mirrors contracts/common.schema.json x-errorCodes (variant list and HTTP statuses were
// generated from it; keep in sync when the contract changes).
use serde::{Deserialize, Serialize};

/// Error code of the common ErrorEnvelope (contracts/common.schema.json).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    BadRequest,
    InvalidParams,
    InvalidCursor,
    InvalidGrant,
    ModelUnknown,
    ReferenceInvalid,
    Unauthorized,
    InsufficientBalance,
    MonthlyLimitExceeded,
    Forbidden,
    OriginForbidden,
    NotAdmin,
    UserDisabled,
    NoCompany,
    CompanyArchived,
    NotFound,
    UserNotFound,
    CompanyNotFound,
    JobNotFound,
    UploadNotFound,
    AssetNotFound,
    SessionNotFound,
    ModelUnavailable,
    CatalogMismatch,
    NoCompanyKey,
    JobStateConflict,
    AlreadyExists,
    IdempotencyConflict,
    IdempotencyInProgress,
    DaemonBusy,
    NotSignedIn,
    AssetExpired,
    PayloadTooLarge,
    UnsupportedMediaType,
    RangeNotSatisfiable,
    UpstreamRefused,
    UpstreamKeyInvalid,
    RateLimited,
    InternalError,
    UpstreamError,
    UpstreamBalanceLow,
    ServerUnreachable,
    ServiceUnavailable,
    UpstreamTimeout,
    Canceled,
    Expired,
    OutcomeUnknown,
    DownloadFailed,
    /// Client side only: a code this build does not know (newer server). Never sent.
    #[serde(other)]
    Unknown,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::BadRequest => "bad_request",
            ErrorCode::InvalidParams => "invalid_params",
            ErrorCode::InvalidCursor => "invalid_cursor",
            ErrorCode::InvalidGrant => "invalid_grant",
            ErrorCode::ModelUnknown => "model_unknown",
            ErrorCode::ReferenceInvalid => "reference_invalid",
            ErrorCode::Unauthorized => "unauthorized",
            ErrorCode::InsufficientBalance => "insufficient_balance",
            ErrorCode::MonthlyLimitExceeded => "monthly_limit_exceeded",
            ErrorCode::Forbidden => "forbidden",
            ErrorCode::OriginForbidden => "origin_forbidden",
            ErrorCode::NotAdmin => "not_admin",
            ErrorCode::UserDisabled => "user_disabled",
            ErrorCode::NoCompany => "no_company",
            ErrorCode::CompanyArchived => "company_archived",
            ErrorCode::NotFound => "not_found",
            ErrorCode::UserNotFound => "user_not_found",
            ErrorCode::CompanyNotFound => "company_not_found",
            ErrorCode::JobNotFound => "job_not_found",
            ErrorCode::UploadNotFound => "upload_not_found",
            ErrorCode::AssetNotFound => "asset_not_found",
            ErrorCode::SessionNotFound => "session_not_found",
            ErrorCode::ModelUnavailable => "model_unavailable",
            ErrorCode::CatalogMismatch => "catalog_mismatch",
            ErrorCode::NoCompanyKey => "no_company_key",
            ErrorCode::JobStateConflict => "job_state_conflict",
            ErrorCode::AlreadyExists => "already_exists",
            ErrorCode::IdempotencyConflict => "idempotency_conflict",
            ErrorCode::IdempotencyInProgress => "idempotency_in_progress",
            ErrorCode::DaemonBusy => "daemon_busy",
            ErrorCode::NotSignedIn => "not_signed_in",
            ErrorCode::AssetExpired => "asset_expired",
            ErrorCode::PayloadTooLarge => "payload_too_large",
            ErrorCode::UnsupportedMediaType => "unsupported_media_type",
            ErrorCode::RangeNotSatisfiable => "range_not_satisfiable",
            ErrorCode::UpstreamRefused => "upstream_refused",
            ErrorCode::UpstreamKeyInvalid => "upstream_key_invalid",
            ErrorCode::RateLimited => "rate_limited",
            ErrorCode::InternalError => "internal_error",
            ErrorCode::UpstreamError => "upstream_error",
            ErrorCode::UpstreamBalanceLow => "upstream_balance_low",
            ErrorCode::ServerUnreachable => "server_unreachable",
            ErrorCode::ServiceUnavailable => "service_unavailable",
            ErrorCode::UpstreamTimeout => "upstream_timeout",
            ErrorCode::Canceled => "canceled",
            ErrorCode::Expired => "expired",
            ErrorCode::OutcomeUnknown => "outcome_unknown",
            ErrorCode::DownloadFailed => "download_failed",
            ErrorCode::Unknown => "unknown",
        }
    }

    /// Fixed HTTP status of the code (x-errorCodes).
    pub fn http_status(self) -> u16 {
        match self {
            ErrorCode::BadRequest => 400,
            ErrorCode::InvalidParams => 400,
            ErrorCode::InvalidCursor => 400,
            ErrorCode::InvalidGrant => 400,
            ErrorCode::ModelUnknown => 400,
            ErrorCode::ReferenceInvalid => 400,
            ErrorCode::Unauthorized => 401,
            ErrorCode::InsufficientBalance => 402,
            ErrorCode::MonthlyLimitExceeded => 402,
            ErrorCode::Forbidden => 403,
            ErrorCode::OriginForbidden => 403,
            ErrorCode::NotAdmin => 403,
            ErrorCode::UserDisabled => 403,
            ErrorCode::NoCompany => 403,
            ErrorCode::CompanyArchived => 403,
            ErrorCode::NotFound => 404,
            ErrorCode::UserNotFound => 404,
            ErrorCode::CompanyNotFound => 404,
            ErrorCode::JobNotFound => 404,
            ErrorCode::UploadNotFound => 404,
            ErrorCode::AssetNotFound => 404,
            ErrorCode::SessionNotFound => 404,
            ErrorCode::ModelUnavailable => 409,
            ErrorCode::CatalogMismatch => 409,
            ErrorCode::NoCompanyKey => 409,
            ErrorCode::JobStateConflict => 409,
            ErrorCode::AlreadyExists => 409,
            ErrorCode::IdempotencyConflict => 409,
            ErrorCode::IdempotencyInProgress => 409,
            ErrorCode::DaemonBusy => 409,
            ErrorCode::NotSignedIn => 409,
            ErrorCode::AssetExpired => 410,
            ErrorCode::PayloadTooLarge => 413,
            ErrorCode::UnsupportedMediaType => 415,
            ErrorCode::RangeNotSatisfiable => 416,
            ErrorCode::UpstreamRefused => 422,
            ErrorCode::UpstreamKeyInvalid => 422,
            ErrorCode::RateLimited => 429,
            ErrorCode::InternalError => 500,
            ErrorCode::UpstreamError => 502,
            ErrorCode::UpstreamBalanceLow => 502,
            ErrorCode::ServerUnreachable => 502,
            ErrorCode::ServiceUnavailable => 503,
            ErrorCode::UpstreamTimeout => 504,
            ErrorCode::Canceled => 409,
            ErrorCode::Expired => 410,
            ErrorCode::OutcomeUnknown => 502,
            ErrorCode::DownloadFailed => 502,
            ErrorCode::Unknown => 500,
        }
    }
}

impl std::fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Error returned by the server/daemon APIs (body = ErrorEnvelope) or produced locally.
/// Transport failures: status 0, code ServerUnreachable.
#[derive(Debug, Clone, thiserror::Error)]
#[error("{code}: {message}")]
pub struct ApiError {
    pub status: u16,
    pub code: ErrorCode,
    /// Russian, user-visible.
    pub message: String,
    pub retry_after: Option<u64>,
    pub details: Option<serde_json::Value>,
}

impl ApiError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        ApiError { status: code.http_status(), code, message: message.into(), retry_after: None, details: None }
    }

    pub fn unreachable(message: impl Into<String>) -> Self {
        ApiError { status: 0, code: ErrorCode::ServerUnreachable, message: message.into(), retry_after: None, details: None }
    }

    /// Skeleton placeholder returned by stubs until the owning task implements them.
    pub fn not_implemented(what: &str) -> Self {
        ApiError::new(ErrorCode::InternalError, format!("not implemented: {what}"))
    }
}

/// Process exit codes of the CLI (daemon-modules.md "commands/").
pub mod exit {
    pub const OK: i32 = 0;
    pub const ERROR: i32 = 1;
    pub const USAGE: i32 = 2;
    pub const ALREADY_RUNNING: i32 = 3;
    pub const NOT_SIGNED_IN: i32 = 4;
    pub const BUDGET: i32 = 5;
    pub const JOB_FAILED: i32 = 6;
    pub const OUTCOME_UNKNOWN: i32 = 7;
    pub const SERVER_UNREACHABLE: i32 = 8;
}

/// Error of a CLI command; mapped to an exit code by `commands::main_entry`.
#[derive(Debug, thiserror::Error)]
pub enum CliError {
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error("{0}")]
    Usage(String),
    #[error("демон уже запущен")]
    AlreadyRunning,
    #[error("Запустите argolink serve")]
    DaemonNotRunning,
    #[error("{0}")]
    JobFailed(String),
    #[error("{0}")]
    OutcomeUnknown(String),
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

impl CliError {
    pub fn not_implemented(what: &str) -> Self {
        CliError::Api(ApiError::not_implemented(what))
    }

    pub fn exit_code(&self) -> i32 {
        match self {
            CliError::Api(e) => match e.code {
                ErrorCode::NotSignedIn | ErrorCode::Unauthorized | ErrorCode::InvalidGrant => exit::NOT_SIGNED_IN,
                ErrorCode::InsufficientBalance
                | ErrorCode::MonthlyLimitExceeded
                | ErrorCode::NoCompany
                | ErrorCode::NoCompanyKey
                | ErrorCode::CompanyArchived => exit::BUDGET,
                ErrorCode::ServerUnreachable => exit::SERVER_UNREACHABLE,
                _ => exit::ERROR,
            },
            CliError::Usage(_) => exit::USAGE,
            CliError::AlreadyRunning => exit::ALREADY_RUNNING,
            CliError::DaemonNotRunning => exit::NOT_SIGNED_IN,
            CliError::JobFailed(_) => exit::JOB_FAILED,
            CliError::OutcomeUnknown(_) => exit::OUTCOME_UNKNOWN,
            CliError::Other(_) => exit::ERROR,
        }
    }
}
