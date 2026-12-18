// argolink download <lj_...|job_...> [--out DIR].
use std::path::PathBuf;

use super::Context;
use super::daemon_client::DaemonClient;
use super::inputs;
use super::generate::{GenerateOutput, Progress, classify, follow_job, print_files, save_results};
use crate::error::CliError;
use crate::output;
use crate::wire::{DownloadState, JobState};

#[derive(Debug, Default, clap::Args)]
pub struct Args {
    /// Идентификатор задачи: lj_… (локальный) или job_… (серверный).
    pub id: String,
    /// Каталог для результатов (по умолчанию текущий).
    #[arg(long, value_name = "КАТАЛОГ")]
    pub out: Option<PathBuf>,
    /// Скачать входные данные задачи (запрос, параметры, референсы) вместо результатов.
    #[arg(long)]
    pub inputs: bool,
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    let client = DaemonClient::from_dir(&ctx.config_dir)?;
    client.require_running().await?;

    // Inputs are exported before any wait/retry logic: they exist even for failed or unfinished jobs.
    if args.inputs {
        let out = args.out.unwrap_or_else(|| PathBuf::from("."));
        let (_, found) = inputs::resolve(&client, &args.id).await?;
        let exported = inputs::export(&client, &found, &out).await?;
        if ctx.json {
            output::print_json(&exported.manifest);
        } else {
            print_files(&exported.files);
        }
        return Ok(());
    }

    let mut job = client.find_job(&args.id).await?;

    // A paid generation whose download gave up (the runner leaves it in phase `downloading`, inactive)
    // is restarted first.
    if !job.active && (job.download.state == DownloadState::Failed ||
        (job.server_state == Some(JobState::OutcomeUnknown) && job.server_job_id.is_some())) {
        if !ctx.json {
            eprintln!("Перепроверяю готовность и скачивание результата…");
        }
        job = client.retry_download(&job.id).await?;
    }
    // Still running (or downloading): wait for it; failures map to their exit codes.
    if matches!(classify(&job), Progress::Running) {
        job = follow_job(&client, &job.id, !ctx.json).await?;
    } else if let Progress::Failed(e) = classify(&job) {
        return Err(e);
    }

    let out = args.out.unwrap_or_else(|| PathBuf::from("."));
    let files = save_results(&client, &job, &out).await?;
    if ctx.json {
        output::print_json(&GenerateOutput {
            session_id: job.session_id.clone(),
            local_job_id: job.id.clone(),
            job_id: job.server_job_id.clone(),
            status: "done".into(),
            estimate: job.estimate.clone(),
            cost: job.cost.clone(),
            files: files.iter().map(|f| f.display().to_string()).collect(),
        });
    } else {
        print_files(&files);
    }
    Ok(())
}
