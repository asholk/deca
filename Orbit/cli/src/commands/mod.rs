// CLI entry: clap definitions, dispatch to command modules, exit code mapping.
use std::path::PathBuf;

use clap::{Parser, Subcommand};

use crate::config::Config;
use crate::error::{CliError, exit};

pub mod balance;
pub mod daemon_client;
pub mod download;
pub mod fal;
pub mod generate;
pub mod inputs;
pub mod jobs;
pub mod login;
pub mod logout;
pub mod models;
pub mod serve;
pub mod tripo;
pub mod status;
pub mod token;
pub mod usage;
pub mod whoami;

#[derive(Debug, Parser)]
#[command(name = "argolink", version, about = "ArgoLink: генерация изображений и видео из терминала")]
pub struct Cli {
    /// Machine-readable output (wire JSON).
    #[arg(long, global = true)]
    pub json: bool,
    /// Configuration directory (default ~/.argolink).
    #[arg(long, global = true, value_name = "DIR")]
    pub config_dir: Option<PathBuf>,
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Вход через браузер (PKCE)
    Login(login::Args),
    /// Выход
    Logout(logout::Args),
    /// Текущий пользователь
    Whoami(whoami::Args),
    /// Баланс и лимиты
    Balance(balance::Args),
    /// Список моделей
    Models(models::Args),
    /// Сгенерировать изображение
    Image(generate::Args),
    /// Сгенерировать видео
    Video(generate::Args),
    /// Список задач
    Jobs(jobs::Args),
    /// Состояние задачи
    Status(status::Args),
    /// Скачать результаты задачи
    Download(download::Args),
    /// Расходы
    Usage(usage::Args),
    /// Запустить демон
    Serve(serve::Args),
    /// Показать токен демона
    Token(token::Args),
    /// fal.ai: озвучка, звуки и музыка ElevenLabs, любые модели fal (свой ключ)
    Fal(fal::Args),
    /// Tripo3D models via fal.ai
    Tripo(tripo::Args),
    /// Check the local media service without printing credentials
    OrbitStatus,
}

/// Shared context of a command run.
#[derive(Debug, Clone)]
pub struct Context {
    pub config_dir: PathBuf,
    pub json: bool,
}

pub async fn run(cli: Cli) -> Result<(), CliError> {
    let ctx = Context { config_dir: Config::dir(cli.config_dir.as_deref()), json: cli.json };
    match cli.command {
        Command::Login(a) => login::run(&ctx, a).await,
        Command::Logout(a) => logout::run(&ctx, a).await,
        Command::Whoami(a) => whoami::run(&ctx, a).await,
        Command::Balance(a) => balance::run(&ctx, a).await,
        Command::Models(a) => models::run(&ctx, a).await,
        Command::Image(a) => generate::run(&ctx, generate::Kind::Image, a).await,
        Command::Video(a) => generate::run(&ctx, generate::Kind::Video, a).await,
        Command::Jobs(a) => jobs::run(&ctx, a).await,
        Command::Status(a) => status::run(&ctx, a).await,
        Command::Download(a) => download::run(&ctx, a).await,
        Command::Usage(a) => usage::run(&ctx, a).await,
        Command::Serve(a) => serve::run(&ctx, a).await,
        Command::Token(a) => token::run(&ctx, a).await,
        Command::Fal(a) => fal::run(&ctx, a).await,
        Command::Tripo(a) => tripo::run(&ctx, a).await,
        Command::OrbitStatus => tripo::status(&ctx).await,
    }
}

/// Parses args (clap exits with 2 on usage errors), runs the command on a tokio runtime,
/// prints errors and returns the process exit code.
pub fn main_entry() -> i32 {
    let cli = Cli::parse();
    let json = cli.json;
    let rt = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("Ошибка запуска: {e}");
            return exit::ERROR;
        }
    };
    match rt.block_on(run(cli)) {
        Ok(()) => exit::OK,
        Err(err) => {
            crate::output::print_error(&err, json);
            err.exit_code()
        }
    }
}
