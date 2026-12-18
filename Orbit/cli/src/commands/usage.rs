// argolink usage [--month YYYY-MM].
use super::Context;
use super::daemon_client::fetch_usage;
use crate::error::CliError;
use crate::output::{self, render_table, short_money_str};
use crate::wire::{UsageListResponse, UsageQuery};

#[derive(Debug, clap::Args)]
pub struct Args {
    /// Месяц в формате ГГГГ-ММ (по умолчанию текущий).
    #[arg(long, value_name = "YYYY-MM")]
    pub month: Option<String>,
}

/// `YYYY-MM` with a month in 01..=12.
pub fn valid_month(s: &str) -> bool {
    let b = s.as_bytes();
    s.len() == 7
        && b[4] == b'-'
        && b[..4].iter().all(u8::is_ascii_digit)
        && b[5..].iter().all(u8::is_ascii_digit)
        && matches!(&s[5..], "01" | "02" | "03" | "04" | "05" | "06" | "07" | "08" | "09" | "10" | "11" | "12")
}

pub fn render(u: &UsageListResponse) -> String {
    let rows: Vec<Vec<String>> = u
        .items
        .iter()
        .map(|i| {
            vec![
                i.created_at.clone(),
                i.model.clone(),
                i.state.to_string(),
                i.cost.as_deref().map_or("—".to_string(), short_money_str),
                i.prompt.clone().unwrap_or_default(),
            ]
        })
        .collect();
    let mut out = String::new();
    if !rows.is_empty() {
        out.push_str(&render_table(&["ДАТА", "МОДЕЛЬ", "СОСТОЯНИЕ", "СТОИМОСТЬ", "ЗАПРОС"], &rows));
        out.push('\n');
    }
    out.push_str(&format!(
        "Итого: задач {}, потрачено {}, в резерве {}",
        u.totals.count,
        short_money_str(&u.totals.cost),
        short_money_str(&u.totals.held)
    ));
    if u.next_cursor.is_some() {
        out.push_str("\nПоказана только первая страница.");
    }
    out
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    if let Some(m) = &args.month {
        if !valid_month(m) {
            return Err(CliError::Usage(format!("Некорректный месяц «{m}»: ожидается формат ГГГГ-ММ, например 2026-10")));
        }
    }
    let q = UsageQuery { month: args.month.clone(), ..Default::default() };
    let usage = fetch_usage(&ctx.config_dir, &q).await?;
    if ctx.json {
        output::print_json(&usage);
    } else {
        println!("{}", render(&usage));
    }
    Ok(())
}
