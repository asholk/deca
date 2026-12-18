#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod codex_policy;
mod daemon;
#[cfg(windows)]
mod desktop;
#[cfg(windows)]
mod duck;
#[cfg(windows)]
mod instance;
mod lifecycle;
mod server;
#[cfg(windows)]
mod startup;
#[cfg(windows)]
mod tray;

use std::{env, error::Error, net::Ipv4Addr};

use daemon::Daemon;
use server::Access;
use tokio::net::TcpListener;

// A WinGet install from the guide can finish after DECA inherited its PATH.
fn with_cli_links(command: &mut std::process::Command) {
    if cfg!(windows)
        && let Some(local) = env::var_os("LOCALAPPDATA")
    {
        let links = std::path::PathBuf::from(local).join("Microsoft/WinGet/Links");
        let current = env::var_os("PATH").unwrap_or_default();
        if links.is_absolute()
            && links.is_dir()
            && !env::split_paths(&current).any(|p| p == links)
            && let Ok(path) = env::join_paths(env::split_paths(&current).chain([links]))
        {
            command.env("PATH", path);
        }
    }
}

fn main() {
    #[cfg(windows)]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--voice-volume")
    {
        duck::listen();
        return;
    }
    let result = run();
    if let Err(error) = result {
        eprintln!("DECA: {error}");
        #[cfg(windows)]
        if !env::args_os().any(|arg| arg == "--serve") {
            desktop::startup_error(&error.to_string());
        }
        std::process::exit(1);
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let port = env::var("CAPROCK_RUST_PORT")
        .unwrap_or_else(|_| "22777".into())
        .parse::<u16>()?;
    #[cfg(windows)]
    let native = env::var_os("CAPROCK_RUST_PHONE_ORIGIN").is_none()
        && !env::args_os().any(|arg| arg == "--serve");
    #[cfg(windows)]
    if native && instance::activate(port) {
        return Ok(());
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let bind = || runtime.block_on(TcpListener::bind((Ipv4Addr::LOCALHOST, port)));
    let listener = match bind() {
        Ok(listener) => listener,
        #[cfg(windows)]
        Err(err) if native && err.kind() == std::io::ErrorKind::AddrInUse => {
            // A simultaneous first launch may still be initializing WebView2.
            let mut attempts = 0;
            loop {
                if instance::activate(port) {
                    return Ok(());
                }
                if attempts == 50 {
                    return Err(err.into());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
                attempts += 1;
                if let Ok(listener) = bind() {
                    break listener;
                }
            }
        }
        Err(err) => return Err(err.into()),
    };
    let address = listener.local_addr()?;
    let access = match env::var("CAPROCK_RUST_PHONE_ORIGIN") {
        Ok(origin) => Access::phone(&origin)?,
        Err(env::VarError::NotPresent) => Access::owner(address.port()),
        Err(err) => return Err(err.into()),
    };
    let daemon = Daemon::from_environment()?;
    println!("DECA · {}", access.public_origin());
    if access.is_phone() {
        println!("Paired mode · HTTPS proxy upstream http://{address}");
    }
    #[cfg(windows)]
    if !access.is_phone() && !env::args_os().any(|arg| arg == "--serve") {
        let origin = access.public_origin().to_owned();
        let profile = daemon.managed_dir().map(std::path::Path::to_path_buf);
        let app = server::app(daemon, access);
        runtime.spawn(async move {
            if let Err(error) = axum::serve(listener, app).await {
                eprintln!("DECA workspace: {error}");
            }
        });
        return desktop::open(&origin, profile);
    }
    runtime.block_on(async { axum::serve(listener, server::app(daemon, access)).await })?;
    Ok(())
}
