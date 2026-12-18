// argolink login [--server URL]: loopback PKCE, hand over to the daemon or create a device session.
use std::sync::Arc;

use super::Context;
use super::daemon_client::{DaemonClient, client_header};
use crate::auth::{LOGIN_TIMEOUT, SessionManager, complete_standalone_login, login_via_browser};
use crate::client::{HttpServerApi, ServerApi};
use crate::config::Config;
use crate::error::CliError;
use crate::output;
use crate::wire::{AuthHandOverRequest, AuthStatus};

#[derive(Debug, clap::Args)]
pub struct Args {
    /// Адрес сервера ArgoLink (по умолчанию из config.json).
    #[arg(long, value_name = "URL")]
    pub server: Option<String>,
}

/// Server URL from the flag, else from config.json; http(s) only, no trailing slash.
pub fn resolve_server(flag: Option<&str>, cfg: &Config) -> Result<String, CliError> {
    let raw = flag
        .map(str::to_string)
        .or_else(|| cfg.server_url.clone())
        .ok_or_else(|| CliError::Usage("Не указан адрес сервера: выполните `argolink login --server URL`".into()))?;
    let url = url::Url::parse(raw.trim())
        .map_err(|_| CliError::Usage(format!("Некорректный адрес сервера: «{raw}»")))?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err(CliError::Usage(format!("Адрес сервера должен начинаться с http:// или https://: «{raw}»")));
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    let mut cfg = Config::load_or_create(&ctx.config_dir)?;
    let server = resolve_server(args.server.as_deref(), &cfg)?;
    let api = Arc::new(HttpServerApi::new(
        url::Url::parse(&server).map_err(|e| CliError::Usage(e.to_string()))?,
        client_header(),
    )?);
    let daemon = DaemonClient::new(&cfg)?;
    let daemon_running = daemon.is_running().await;

    // Without a daemon this process must own the session lock; fail before opening the browser.
    let manager = if daemon_running {
        None
    } else {
        let m = SessionManager::load(&ctx.config_dir, api.clone()).map_err(|e| {
            CliError::Other(e.context("сессию использует другой процесс (запущен ли `argolink serve`?)"))
        })?;
        Some(m)
    };

    let tokens = login_via_browser(api.as_ref(), &server, LOGIN_TIMEOUT).await?;

    let status: AuthStatus = match manager {
        None => {
            let status = daemon
                .hand_over(&AuthHandOverRequest { server_url: server.clone(), access_token: tokens.access_token.clone() })
                .await?;
            // The temporary CLI session is no longer needed (best effort).
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), api.logout(&tokens.refresh_token)).await;
            status
        }
        Some(manager) => {
            let status =
                complete_standalone_login(&manager, api.as_ref(), &server, &cfg.machine_id, &tokens).await?;
            if cfg.server_url.as_deref() != Some(server.as_str()) {
                cfg.server_url = Some(server.clone());
                cfg.save(&ctx.config_dir)?;
            }
            status
        }
    };

    if ctx.json {
        output::print_json(&status);
    } else {
        match &status.user {
            Some(u) => println!("Вы вошли как {} ({})", u.name, u.email),
            None => println!("Вход выполнен"),
        }
        if daemon_running {
            println!("Вход передан запущенному демону.");
        }
    }
    Ok(())
}
