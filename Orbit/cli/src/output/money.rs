// Compact money formatting for terminal output.
use crate::money;

/// Micro-dollars -> "$0.06": at least 2 and at most 6 fractional digits, trailing zeros trimmed.
pub fn short_usd(micros: i64) -> String {
    let full = money::format(micros.abs());
    let (int_part, frac) = full.split_once('.').unwrap_or((full.as_str(), "00"));
    let mut frac = frac.trim_end_matches('0').to_string();
    while frac.len() < 2 {
        frac.push('0');
    }
    let sign = if micros < 0 { "-" } else { "" };
    format!("{sign}${int_part}.{frac}")
}

/// "≈ $0.06" for a hold/estimate.
pub fn approx_usd(micros: i64) -> String {
    format!("≈ {}", short_usd(micros))
}

/// Wire Money string ("0.060000") -> short form; falls back to the raw string when unparsable.
pub fn short_money_str(s: &str) -> String {
    match money::parse(s) {
        Ok(m) => short_usd(m),
        Err(_) => s.to_string(),
    }
}
