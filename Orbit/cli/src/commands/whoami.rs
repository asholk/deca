// argolink whoami.
use super::Context;
use super::daemon_client::fetch_me;
use crate::error::CliError;
use crate::output::{self, short_money_str};
use crate::wire::MeResponse;

#[derive(Debug, clap::Args)]
pub struct Args {}

/// Human-readable lines of `whoami`.
pub fn render(me: &MeResponse) -> String {
    let mut lines = vec![format!("Пользователь: {} ({})", me.user.name, me.user.email)];
    if me.is_admin {
        lines.push("Роль: администратор".to_string());
    }
    match &me.company {
        Some(c) => lines.push(format!("Компания: {}{}", c.name, if c.archived { " (в архиве)" } else { "" })),
        None => lines.push("Компания: не назначена".to_string()),
    }
    if let Some(b) = &me.budget {
        lines.push(format!("Доступно для трат: {}", short_money_str(&b.can_spend_up_to)));
    }
    if !me.can_generate {
        lines.push(format!("Генерация недоступна: {}", super::balance::blocked_text(me.blocked_reason.as_deref())));
    }
    lines.join("\n")
}

pub async fn run(ctx: &Context, _args: Args) -> Result<(), CliError> {
    let me = fetch_me(&ctx.config_dir).await?;
    if ctx.json {
        output::print_json(&me);
    } else {
        println!("{}", render(&me));
    }
    Ok(())
}
