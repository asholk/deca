// argolink balance.
use super::Context;
use super::daemon_client::fetch_me;
use crate::error::CliError;
use crate::output::{self, short_money_str};
use crate::wire::MeResponse;

#[derive(Debug, clap::Args)]
pub struct Args {}

/// Russian explanation of `blockedReason`.
pub fn blocked_text(reason: Option<&str>) -> &'static str {
    match reason {
        Some("no_company") => "вы не состоите в компании",
        Some("company_archived") => "компания в архиве",
        Some("no_company_key") => "у компании не задан ключ ArgoLink",
        Some("user_disabled") => "учётная запись отключена",
        Some("insufficient_balance") => "не хватает средств на балансе компании",
        Some("monthly_limit_exceeded") => "исчерпан месячный лимит",
        _ => "причина не указана",
    }
}

/// Human-readable budget summary.
pub fn render(me: &MeResponse) -> String {
    let Some(b) = &me.budget else {
        return format!("Бюджет недоступен: {}", blocked_text(me.blocked_reason.as_deref()));
    };
    let company = me.company.as_ref().map_or("—", |c| c.name.as_str());
    let mut lines = vec![
        format!("Компания: {company}"),
        format!("Баланс компании: {}", short_money_str(&b.company_balance)),
        format!("  в резерве: {}", short_money_str(&b.company_held)),
        format!("  доступно: {}", short_money_str(&b.company_available)),
        format!("Месяц {} (сброс {}):", b.month, b.month_resets_at),
        format!("  потрачено: {}", short_money_str(&b.month_spent)),
        format!("  в резерве: {}", short_money_str(&b.month_held)),
    ];
    match (&b.monthly_limit, &b.month_remaining) {
        (Some(limit), Some(rest)) => {
            lines.push(format!("  лимит: {}, осталось: {}", short_money_str(limit), short_money_str(rest)));
        }
        _ => lines.push("  лимит: не задан".to_string()),
    }
    lines.push(format!("Можно потратить сейчас: {}", short_money_str(&b.can_spend_up_to)));
    if !me.can_generate {
        lines.push(format!("Генерация недоступна: {}", blocked_text(me.blocked_reason.as_deref())));
    }
    lines.join("\n")
}

pub async fn run(ctx: &Context, _args: Args) -> Result<(), CliError> {
    let me = fetch_me(&ctx.config_dir).await?;
    if ctx.json {
        output::print_json(&me.budget);
    } else {
        println!("{}", render(&me));
    }
    Ok(())
}
