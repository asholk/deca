// Terminal output: human-readable Russian text or --json (wire JSON).
pub mod money;
pub mod table;

use serde::Serialize;

use crate::error::{CliError, ErrorCode};

pub use money::{approx_usd, short_money_str, short_usd};
pub use table::render_table;

pub fn print_json<T: Serialize>(value: &T) {
    match serde_json::to_string_pretty(value) {
        Ok(s) => println!("{s}"),
        Err(e) => eprintln!("Ошибка вывода JSON: {e}"),
    }
}

/// Machine-readable error code of a command error (`error.code` in `--json` output).
///
/// API errors keep their contract code; CLI-local failures get fixed codes.
pub fn error_code(err: &CliError) -> String {
    match err {
        CliError::Api(e) => e.code.as_str().to_string(),
        CliError::Usage(_) => ErrorCode::InvalidParams.as_str().to_string(),
        CliError::AlreadyRunning => "already_running".to_string(),
        CliError::DaemonNotRunning => "daemon_not_running".to_string(),
        CliError::JobFailed(_) => "job_failed".to_string(),
        CliError::OutcomeUnknown(_) => ErrorCode::OutcomeUnknown.as_str().to_string(),
        CliError::Other(_) => ErrorCode::InternalError.as_str().to_string(),
    }
}

/// User-visible message of a command error (Russian), with a hint where one helps.
pub fn error_message(err: &CliError) -> String {
    match err {
        CliError::Api(e) => match e.code {
            ErrorCode::NotSignedIn | ErrorCode::InvalidGrant => {
                format!("{}\nВыполните `argolink login`.", e.message)
            }
            _ => e.message.clone(),
        },
        CliError::DaemonNotRunning => "Демон не запущен: запустите `argolink serve`.".to_string(),
        CliError::AlreadyRunning => "Демон уже запущен (порт занят).".to_string(),
        other => format!("{other:#}"),
    }
}

/// Prints a command error: text to stderr, or the ErrorEnvelope JSON with --json.
pub fn print_error(err: &CliError, json: bool) {
    if json {
        let mut error = serde_json::json!({ "code": error_code(err), "message": error_message(err) });
        if let CliError::Api(e) = err {
            if let Some(after) = e.retry_after {
                error["retryAfter"] = after.into();
            }
        }
        print_json(&serde_json::json!({ "error": error }));
    } else {
        eprintln!("Ошибка: {}", error_message(err));
    }
}
