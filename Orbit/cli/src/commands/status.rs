// argolink status <lj_...|job_...>.
use super::Context;
use super::daemon_client::DaemonClient;
use super::inputs;
use super::jobs::phase_text;
use crate::error::CliError;
use crate::output::{self, short_money_str};
use crate::wire::LocalJob;

#[derive(Debug, Default, clap::Args)]
pub struct Args {
    /// Идентификатор задачи: lj_… (локальный) или job_… (серверный).
    pub id: String,
    /// Показать входные данные задачи: запрос, модель, параметры и референсы.
    #[arg(long)]
    pub inputs: bool,
}

/// Multi-line description of one job.
pub fn render(job: &LocalJob) -> String {
    let mut lines = vec![
        format!("Задача: {}", job.id),
        format!("Серверная задача: {}", job.server_job_id.as_deref().unwrap_or("—")),
        format!("Модель: {} ({})", job.model, job.kind),
        format!("Состояние: {}", phase_text(job)),
        format!("Ход: {}%", job.progress),
    ];
    if let Some(eta) = job.eta_seconds {
        lines.push(format!("Осталось примерно: {eta} с"));
    }
    if let Some(e) = &job.estimate {
        lines.push(format!("Оценка: ≈ {}", short_money_str(e)));
    }
    if let Some(c) = &job.cost {
        lines.push(format!("Стоимость: {}", short_money_str(c)));
    }
    if job.download.total > 0 || job.download.state != crate::wire::DownloadState::None {
        lines.push(format!(
            "Скачивание: {} ({} из {} байт, попыток: {})",
            job.download.state, job.download.done, job.download.total, job.download.attempts
        ));
    }
    if let Some(err) = job.error.as_ref().or(job.download.error.as_ref()) {
        lines.push(format!("Ошибка: {} ({})", err.message, err.code));
    }
    lines.push(format!("Создана: {}", job.created_at));
    lines.push(format!("Обновлена: {}", job.updated_at));
    lines.join("\n")
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    let client = DaemonClient::from_dir(&ctx.config_dir)?;
    client.require_running().await?;
    if args.inputs {
        let (_, found) = inputs::resolve(&client, &args.id).await?;
        if ctx.json {
            output::print_json(&inputs::inputs_json(&found, None));
        } else {
            println!("{}", inputs::render(&found));
        }
        return Ok(());
    }
    let job = client.find_job(&args.id).await?;
    if ctx.json {
        output::print_json(&job);
    } else {
        println!("{}", render(&job));
    }
    Ok(())
}
