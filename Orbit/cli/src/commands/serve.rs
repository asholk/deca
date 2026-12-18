// argolink serve [--port N] [--bind ADDR]: run the daemon in the foreground.
use std::net::IpAddr;

use super::Context;
use super::daemon_client::DaemonClient;
use crate::config::Config;
use crate::error::CliError;

#[derive(Debug, clap::Args)]
pub struct Args {
    /// Порт (на этот запуск; в config.json не сохраняется).
    #[arg(long)]
    pub port: Option<u16>,
    /// Адрес для прослушивания. Не loopback-адрес включает удалённый доступ на этот запуск.
    #[arg(long)]
    pub bind: Option<String>,
}

/// Applies the per-run overrides to a config (not saved).
pub fn apply_overrides(cfg: &mut Config, args: &Args) -> Result<(), CliError> {
    if let Some(p) = args.port {
        if p == 0 {
            return Err(CliError::Usage("Порт должен быть в диапазоне 1–65535".into()));
        }
        cfg.port = p;
    }
    if let Some(b) = &args.bind {
        let ip: IpAddr = b.parse().map_err(|_| CliError::Usage(format!("Некорректный адрес для --bind: «{b}»")))?;
        cfg.bind = b.clone();
        if !ip.is_loopback() {
            cfg.allow_remote = true;
        }
    }
    Ok(())
}

/// True when the error chain contains an `AddrInUse` I/O error (the daemon is already running).
pub fn is_addr_in_use(err: &anyhow::Error) -> bool {
    err.chain().any(|c| c.downcast_ref::<std::io::Error>().is_some_and(|e| e.kind() == std::io::ErrorKind::AddrInUse))
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    let mut cfg = Config::load_or_create(&ctx.config_dir)?;
    apply_overrides(&mut cfg, &args)?;
    // Fast path: our own daemon already answers on this port.
    if DaemonClient::new(&cfg)?.is_running().await {
        return Err(CliError::AlreadyRunning);
    }
    match crate::daemon::serve(cfg, ctx.config_dir.clone()).await {
        Ok(()) => Ok(()),
        Err(e) if is_addr_in_use(&e) => Err(CliError::AlreadyRunning),
        Err(e) => match e.downcast::<CliError>() {
            Ok(cli) => Err(cli),
            Err(e) => Err(CliError::Other(e)),
        },
    }
}
