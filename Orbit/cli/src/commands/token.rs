// argolink token: print the daemon token (for adding a remote host).
use super::Context;
use crate::config::Config;
use crate::error::CliError;
use crate::output;

#[derive(Debug, clap::Args)]
pub struct Args {}

pub async fn run(ctx: &Context, _args: Args) -> Result<(), CliError> {
    let cfg = Config::load_or_create(&ctx.config_dir)?;
    if ctx.json {
        output::print_json(&serde_json::json!({ "token": cfg.token, "port": cfg.port, "machineId": cfg.machine_id }));
        return Ok(());
    }
    // The token alone goes to stdout (easy to pipe); the warning goes to stderr.
    eprintln!("Внимание: токен демона — секрет. Он даёт полный доступ к вашим задачам и результатам; не публикуйте его.");
    eprintln!("Чтобы подключить другой компьютер или телефон, укажите адрес демона (порт {}) и этот токен.", cfg.port);
    println!("{}", cfg.token);
    Ok(())
}
