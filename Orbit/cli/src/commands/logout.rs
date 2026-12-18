// argolink logout.
use super::Context;
use super::daemon_client::{DaemonClient, DirectServer};
use crate::auth::SESSION_FILE;
use crate::error::CliError;
use crate::output;
use crate::wire::AuthStatus;

#[derive(Debug, clap::Args)]
pub struct Args {
    /// Выйти, даже если у демона есть активные задачи.
    #[arg(long)]
    pub force: bool,
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    let client = DaemonClient::from_dir(&ctx.config_dir)?;
    let status = match client.sign_out(args.force).await {
        Ok(s) => s,
        Err(CliError::DaemonNotRunning) => {
            if !ctx.config_dir.join(SESSION_FILE).exists() {
                AuthStatus::default()
            } else {
                // The manager logs the session out on the server (best effort) and deletes session.json.
                DirectServer::open(&ctx.config_dir)?.manager.sign_out().await
            }
        }
        Err(e) => return Err(e),
    };
    if ctx.json {
        output::print_json(&status);
    } else {
        println!("Вы вышли из ArgoLink.");
    }
    Ok(())
}
