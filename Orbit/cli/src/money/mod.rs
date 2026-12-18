// Money: wire decimal USD strings <-> i64 micro-dollars (same rules as the server).
use crate::error::{ApiError, ErrorCode};

pub const MICROS_PER_USD: i64 = 1_000_000;

/// Maximum number of integer digits of a Money string (contract `Money` pattern).
const MAX_INT_DIGITS: usize = 12;

fn bad(s: &str) -> ApiError {
    ApiError::new(ErrorCode::BadRequest, format!("Некорректная денежная сумма: «{s}»"))
}

/// "12.5" -> 12_500_000. Up to 6 fractional digits, optional leading '-'. Error: bad_request.
///
/// Accepted grammar (contract `Money`): `-?(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?`. Anything else
/// (empty string, `+`, exponent, spaces, a trailing dot, more than 6 decimals) is rejected.
pub fn parse(s: &str) -> Result<i64, ApiError> {
    let (neg, body) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s),
    };
    let (int_part, frac_part) = match body.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (body, None),
    };
    if int_part.is_empty() || int_part.len() > MAX_INT_DIGITS || !int_part.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad(s));
    }
    if int_part.len() > 1 && int_part.starts_with('0') {
        return Err(bad(s));
    }
    let mut micros: i64 = int_part.parse::<i64>().map_err(|_| bad(s))? * MICROS_PER_USD;
    if let Some(f) = frac_part {
        if f.is_empty() || f.len() > 6 || !f.bytes().all(|b| b.is_ascii_digit()) {
            return Err(bad(s));
        }
        let padded = format!("{f:0<6}");
        micros += padded.parse::<i64>().map_err(|_| bad(s))?;
    }
    Ok(if neg { -micros } else { micros })
}

/// 12_500_000 -> "12.500000"; -1 -> "-0.000001". Always 6 fractional digits.
pub fn format(micros: i64) -> String {
    let sign = if micros < 0 { "-" } else { "" };
    let abs = micros.unsigned_abs();
    format!("{sign}{}.{:06}", abs / 1_000_000, abs % 1_000_000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid() {
        assert_eq!(parse("0").unwrap(), 0);
        assert_eq!(parse("12.5").unwrap(), 12_500_000);
        assert_eq!(parse("0.0874").unwrap(), 87_400);
        assert_eq!(parse("-0.000001").unwrap(), -1);
        assert_eq!(parse("999999999999.999999").unwrap(), 999_999_999_999_999_999);
        assert_eq!(parse("-0").unwrap(), 0);
    }

    #[test]
    fn rejects_invalid() {
        for s in ["", "-", ".5", "1.", "1.1234567", "01", "+1", "1e3", " 1", "1 ", "1,5", "--1", "1000000000000", "a"] {
            let e = parse(s).unwrap_err();
            assert_eq!(e.code, ErrorCode::BadRequest, "{s}");
        }
    }

    #[test]
    fn roundtrip() {
        for v in [0, 1, -1, 15_000, 14_490_000, -250_000_000] {
            assert_eq!(parse(&format(v)).unwrap(), v);
        }
    }
}
