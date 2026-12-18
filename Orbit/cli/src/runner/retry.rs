// Error classification and backoff for the runner's server calls.
use std::time::Duration;

use crate::error::{ApiError, ErrorCode};

/// What to do with a failed server call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Class {
    /// No usable session: keep the job as it is and wait for an auth change.
    Pause,
    /// Transient (network, 5xx, 429, idempotency in progress): back off and repeat the same request.
    Retry,
    /// The server answered with a definite error (4xx: budget, validation, ...): no retry.
    Fatal,
}

pub(crate) fn classify(e: &ApiError) -> Class {
    match e.code {
        ErrorCode::NotSignedIn => Class::Pause,
        // `with_token` already refreshed once; a second 401 is treated as transient so a flapping
        // server does not turn a paid job into a rejected one.
        ErrorCode::Unauthorized
        | ErrorCode::ServerUnreachable
        | ErrorCode::RateLimited
        | ErrorCode::IdempotencyInProgress
        | ErrorCode::ServiceUnavailable
        | ErrorCode::UpstreamTimeout => Class::Retry,
        _ if e.status == 0 || e.status == 429 || e.status >= 500 => Class::Retry,
        _ => Class::Fatal,
    }
}

/// Exponential backoff with jitter: `base * 2^(attempt-1)` capped at `max`, scaled by a random factor
/// in [0.75, 1.25) (still capped), and never shorter than the server's `Retry-After` (seconds).
pub(crate) fn backoff(attempt: u32, base: Duration, max: Duration, retry_after: Option<u64>) -> Duration {
    let shift = attempt.max(1).saturating_sub(1).min(20);
    let exp = base.saturating_mul(1u32 << shift).min(max);
    let jitter: f64 = 0.75 + rand::random::<f64>() * 0.5;
    let delay = exp.mul_f64(jitter).min(max);
    match retry_after {
        Some(s) => delay.max(Duration::from_secs(s)),
        None => delay,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classification() {
        assert_eq!(classify(&ApiError::new(ErrorCode::NotSignedIn, "x")), Class::Pause);
        assert_eq!(classify(&ApiError::unreachable("x")), Class::Retry);
        assert_eq!(classify(&ApiError::new(ErrorCode::RateLimited, "x")), Class::Retry);
        assert_eq!(classify(&ApiError::new(ErrorCode::IdempotencyInProgress, "x")), Class::Retry);
        assert_eq!(classify(&ApiError::new(ErrorCode::InternalError, "x")), Class::Retry);
        assert_eq!(classify(&ApiError::new(ErrorCode::InsufficientBalance, "x")), Class::Fatal);
        assert_eq!(classify(&ApiError::new(ErrorCode::MonthlyLimitExceeded, "x")), Class::Fatal);
        assert_eq!(classify(&ApiError::new(ErrorCode::NoCompany, "x")), Class::Fatal);
        assert_eq!(classify(&ApiError::new(ErrorCode::InvalidParams, "x")), Class::Fatal);
    }

    #[test]
    fn backoff_grows_caps_and_honours_retry_after() {
        let base = Duration::from_secs(2);
        let max = Duration::from_secs(60);
        let d1 = backoff(1, base, max, None);
        assert!(d1 >= Duration::from_millis(1500) && d1 < Duration::from_millis(2500));
        let d3 = backoff(3, base, max, None);
        assert!(d3 >= Duration::from_secs(6) && d3 < Duration::from_secs(10));
        assert!(backoff(30, base, max, None) <= max);
        assert!(backoff(1, base, max, Some(30)) >= Duration::from_secs(30));
    }
}
