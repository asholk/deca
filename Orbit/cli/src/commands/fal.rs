// argolink fal: fal.ai with its own key (ElevenLabs voice, sound effects, music; any fal model).
//
//   argolink fal key set [--stdin]        save the key (stdin; scripts/set-fal-key.ps1 hides the input)
//   argolink fal key status | remove
//   argolink fal tts "Текст" [--turbo] [-p voice=Rachel] [--out DIR]
//   argolink fal sfx "Звук" [-p duration_seconds=5]
//   argolink fal music "Описание" [-p music_length_ms=30000]
//   argolink fal run <endpoint> --input '{"text":"..."}' | --input-file in.json
//
// Runs directly against fal (the daemon is not needed); files land in --out or ~/.argolink/fal/<id>/.
use std::collections::HashMap;
use std::io::{BufRead, IsTerminal};
use std::path::PathBuf;

use serde_json::Value;

use super::Context;
use crate::error::CliError;
use crate::fal;
use crate::output;

#[derive(Debug, clap::Args)]
pub struct Args {
    #[command(subcommand)]
    pub cmd: FalCmd,
}

#[derive(Debug, clap::Subcommand)]
pub enum FalCmd {
    /// Ключ fal: set / status / remove
    Key {
        #[command(subcommand)]
        cmd: KeyCmd,
    },
    /// Озвучка ElevenLabs v4 (--turbo: v4 Turbo, дешевле)
    Tts {
        text: String,
        #[arg(long)]
        turbo: bool,
        #[command(flatten)]
        common: Common,
    },
    /// Звуковой эффект ElevenLabs Sound Effects v3
    Sfx {
        text: String,
        #[command(flatten)]
        common: Common,
    },
    /// Музыка ElevenLabs Music v2.5
    Music {
        prompt: String,
        #[command(flatten)]
        common: Common,
    },
    /// Любая модель fal по идентификатору (например elevenlabs/tts/eleven-v4)
    Run {
        model: String,
        /// Входные параметры JSON-объектом
        #[arg(long, conflicts_with = "input_file")]
        input: Option<String>,
        /// Файл с входными параметрами (JSON)
        #[arg(long, value_name = "PATH")]
        input_file: Option<PathBuf>,
        #[arg(long, value_name = "DIR")]
        out: Option<PathBuf>,
    },
}

#[derive(Debug, clap::Subcommand)]
pub enum KeyCmd {
    /// Сохранить ключ (читается из stdin)
    Set {
        /// Читать ключ из stdin без подсказки (для скриптов)
        #[arg(long)]
        stdin: bool,
    },
    /// Показать, задан ли ключ (только последние 4 символа)
    Status,
    /// Удалить сохранённый ключ
    Remove,
}

#[derive(Debug, clap::Args)]
pub struct Common {
    /// Дополнительный параметр модели key=value (значение — JSON или строка), можно несколько
    #[arg(short = 'p', long = "param", value_name = "KEY=VALUE")]
    pub params: Vec<String>,
    /// Папка для результата (по умолчанию ~/.argolink/fal/<id>)
    #[arg(long, value_name = "DIR")]
    pub out: Option<PathBuf>,
}

pub async fn run(ctx: &Context, args: Args) -> Result<(), CliError> {
    match args.cmd {
        FalCmd::Key { cmd } => key(ctx, cmd),
        FalCmd::Tts { text, turbo, common } => preset(ctx, if turbo { "tts-turbo" } else { "tts" }, &text, common).await,
        FalCmd::Sfx { text, common } => preset(ctx, "sfx", &text, common).await,
        FalCmd::Music { prompt, common } => preset(ctx, "music", &prompt, common).await,
        FalCmd::Run { model, input, input_file, out } => {
            let raw = match (input, input_file) {
                (Some(s), _) => s,
                (None, Some(p)) => std::fs::read_to_string(&p).map_err(|e| CliError::Usage(format!("{}: {e}", p.display())))?,
                (None, None) => "{}".to_string(),
            };
            let input: Value = serde_json::from_str(&raw).map_err(|e| CliError::Usage(format!("--input: некорректный JSON: {e}")))?;
            if !input.is_object() {
                return Err(CliError::Usage("--input должен быть JSON-объектом".into()));
            }
            execute(ctx, &model, input, out).await
        }
    }
}

fn key(ctx: &Context, cmd: KeyCmd) -> Result<(), CliError> {
    match cmd {
        KeyCmd::Set { stdin } => {
            let interactive = !stdin && std::io::stdin().is_terminal();
            if interactive {
                eprintln!("Вставьте ключ fal (https://fal.ai/dashboard/keys) и нажмите Enter.");
                eprintln!("Ввод будет виден на экране; чтобы скрыть его, используйте scripts/set-fal-key.ps1.");
            }
            let mut line = String::new();
            std::io::stdin().lock().read_line(&mut line).map_err(|e| CliError::Other(e.into()))?;
            let st = fal::save_key(&ctx.config_dir, &line)?;
            if ctx.json {
                output::print_json(&st);
            } else {
                println!("Ключ fal сохранён ({}), файл {}", st.hint.unwrap_or_default(), ctx.config_dir.join(fal::KEY_FILE).display());
                if std::env::var(fal::KEY_ENV).is_ok() {
                    eprintln!("Внимание: задана переменная {}, она важнее сохранённого ключа.", fal::KEY_ENV);
                }
            }
            Ok(())
        }
        KeyCmd::Status => {
            let st = fal::key_status(&ctx.config_dir);
            if ctx.json {
                output::print_json(&st);
            } else if st.configured {
                let src = match st.source {
                    Some(fal::KeySource::Env) => format!("переменная {}", fal::KEY_ENV),
                    _ => format!("файл {}", ctx.config_dir.join(fal::KEY_FILE).display()),
                };
                println!("Ключ fal задан: {} ({src})", st.hint.unwrap_or_default());
            } else {
                println!("Ключ fal не задан. Запустите scripts/set-fal-key.ps1 или `argolink fal key set`.");
            }
            Ok(())
        }
        KeyCmd::Remove => {
            let removed = fal::delete_key(&ctx.config_dir)?;
            if ctx.json {
                output::print_json(&serde_json::json!({ "removed": removed }));
            } else if removed {
                println!("Ключ fal удалён.");
            } else {
                println!("Сохранённого ключа fal не было.");
            }
            Ok(())
        }
    }
}

fn parse_params(list: &[String]) -> Result<HashMap<String, Value>, CliError> {
    let mut out = HashMap::new();
    for p in list {
        let (k, v) = p.split_once('=').ok_or_else(|| CliError::Usage(format!("-p {p}: ожидается key=value")))?;
        let v = serde_json::from_str::<Value>(v).unwrap_or_else(|_| Value::String(v.to_string()));
        out.insert(k.trim().to_string(), v);
    }
    Ok(out)
}

async fn preset(ctx: &Context, name: &str, text: &str, common: Common) -> Result<(), CliError> {
    let params = parse_params(&common.params)?;
    let (model, input) = fal::preset_input(name, text, &params)?;
    execute(ctx, &model, input, common.out).await
}

async fn execute(ctx: &Context, model: &str, input: Value, out: Option<PathBuf>) -> Result<(), CliError> {
    let client = fal::FalClient::from_dir(&ctx.config_dir)?;
    let id = crate::ids::new_id("fal");
    let out_dir = out.unwrap_or_else(|| ctx.config_dir.join(fal::RESULTS_DIR).join(&id));
    let quiet = ctx.json;
    let progress = move |st: fal::FalState, pos: Option<u64>| {
        if quiet {
            return;
        }
        match (st, pos) {
            (fal::FalState::Queued, Some(p)) => eprintln!("в очереди fal, позиция {p}"),
            (fal::FalState::Queued, None) => eprintln!("в очереди fal"),
            (fal::FalState::Running, _) => eprintln!("выполняется…"),
            (fal::FalState::Downloading, _) => eprintln!("скачиваю результат…"),
            _ => {}
        }
    };
    let on_request = move |rid: &str| {
        if !quiet {
            eprintln!("fal: задача {rid}");
        }
    };
    let (result, files) = fal::run_to_end(&client, model, &input, &out_dir, &progress, &on_request)
        .await
        .map_err(CliError::Api)?;
    if ctx.json {
        output::print_json(&serde_json::json!({ "id": id, "model": model, "dir": out_dir.display().to_string(), "files": files, "result": result }));
    } else {
        if files.is_empty() {
            println!("Готово, файлов в ответе нет. Ответ: {}", out_dir.join("result.json").display());
        }
        for f in &files {
            println!("{}", f.path);
        }
    }
    Ok(())
}
