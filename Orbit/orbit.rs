//! A single entry point. Never shell-expand prompts or credentials.
mod attach;
mod studio;
use std::{
    env,
    process::{Command, ExitCode},
};

const HELP: &str = "Orbit - local agents and creative tools
  orbit attach FILE       Copy selected media into this DECA workspace
  orbit telegram          Personal Telegram, forums and DECA links (Windows)
  orbit status             Core and media availability
  orbit core <command>     Sessions, projects, MCP and service control
  orbit argo <command>     ArgoLink images, video, jobs and downloads
  orbit fal <command>      fal.ai audio and model endpoints
  orbit tripo studio       Direct Tripo Studio via Codex OAuth (status, tools, active, task, call)
  orbit tripo <command>    Tripo3D via fal.ai (text, image, views)
  orbit media serve        Local media daemon
Use --help after a command to see its options.";

fn run(bin: &str, args: &[std::ffi::OsString]) -> bool {
    let exe = env::current_exe()
        .unwrap()
        .with_file_name(format!("orbit-{bin}{}", env::consts::EXE_SUFFIX));
    match Command::new(&exe).args(args).status() {
        Ok(s) => s.success(),
        Err(e) => {
            eprintln!("Orbit {bin}: {e}");
            false
        }
    }
}
fn main() -> ExitCode {
    let mut args: Vec<_> = env::args_os().skip(1).collect();
    let cmd = if args.is_empty() {
        String::new()
    } else {
        args.remove(0).to_string_lossy().to_string()
    };
    if matches!(cmd.as_str(), "tripo" | "tripo3d") && args.first().is_some_and(|x| x == "studio") {
        return studio::main(args);
    }
    if matches!(cmd.as_str(), "telegram" | "tg") {
        let Some(root) = dirs::data_local_dir().map(|p| p.join("Orbit")) else {
            return ExitCode::FAILURE;
        };
        let gui = args.first().is_some_and(|s| s == "connect");
        let python = if gui { "pythonw.exe" } else { "python.exe" };
        let mut proc = Command::new(root.join("telegram-venv/Scripts").join(python));
        proc.arg("-I")
            .arg(root.join("telegram_client.py"))
            .args(args);
        let result = if gui {
            use std::process::Stdio;
            proc.stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map(|_| true)
        } else {
            proc.status().map(|s| s.success())
        };
        return match result {
            Ok(true) => ExitCode::SUCCESS,
            Ok(false) => ExitCode::FAILURE,
            Err(e) => {
                eprintln!("Orbit Telegram is unavailable: {e}");
                ExitCode::FAILURE
            }
        };
    }
    if cmd == "attach" {
        if args.len() != 1 {
            eprintln!("Usage: orbit attach FILE");
            return ExitCode::FAILURE;
        }
        return match attach::publish(std::path::Path::new("."), std::path::Path::new(&args[0])) {
            Ok(path) => {
                println!("{}", path.to_string_lossy().replace('\\', "/"));
                ExitCode::SUCCESS
            }
            Err(err) => {
                eprintln!("Orbit attach: {err}");
                ExitCode::FAILURE
            }
        };
    }
    let bin = match cmd.as_str() {
        "" | "help" | "--help" | "-h" => {
            println!("{HELP}");
            return ExitCode::SUCCESS;
        }
        "status" => {
            let core = run("core", &["status".into()]);
            let media = run("media", &["orbit-status".into()]);
            return if core && media {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            };
        }
        "core" | "sessions" => {
            if cmd == "sessions" {
                args.insert(0, "sessions".into());
            }
            "core"
        }
        "argo" | "argolink" | "media" => "media",
        "fal" | "tripo" | "tripo3d" => {
            args.insert(0, if cmd == "fal" { "fal" } else { "tripo" }.into());
            "media"
        }
        _ => {
            eprintln!("{HELP}");
            return ExitCode::from(2);
        }
    };
    if args.is_empty() || (args.len() == 1 && (cmd == "fal" || cmd.starts_with("tripo"))) {
        args.push("--help".into())
    }
    if bin == "media" {
        if let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
            apply_folder(&mut args, std::path::Path::new(&home));
        }
    }
    if run(bin, &args) {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
fn apply_folder(args: &mut Vec<std::ffi::OsString>, home: &std::path::Path) {
    if args.first().is_none_or(|a| a != "tripo")
        || args.len() < 2
        || args.iter().any(|a| {
            let v = a.to_string_lossy();
            matches!(
                v.as_ref(),
                "--out" | "--config-dir" | "--help" | "-h" | "--dry-run"
            ) || v.starts_with("--out=")
                || v.starts_with("--config-dir=")
        })
    {
        return;
    }
    let Ok(value) = std::fs::read_to_string(home.join(".argolink/tripo-folder")) else {
        return;
    };
    let root = std::path::Path::new(value.trim());
    if root.is_absolute() && root.is_dir() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let out = root.join(format!("tripo-{stamp}-{}", std::process::id()));
        args.splice(1..1, ["--out".into(), out.into_os_string()]);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn folder_precedence() {
        let home = std::env::temp_dir().join(format!("orbit-test-{}", std::process::id()));
        std::fs::create_dir_all(home.join(".argolink")).unwrap();
        let config = home.join(".argolink/tripo-folder");
        std::fs::write(&config, home.to_str().unwrap()).unwrap();
        for flag in [
            "--out=other",
            "--out",
            "--config-dir=other",
            "--dry-run",
            "",
        ] {
            let mut args = vec!["tripo".into(), "text".into(), "mug".into()];
            if !flag.is_empty() {
                args.push(flag.into())
            }
            let saved = args.clone();
            apply_folder(&mut args, &home);
            if flag.is_empty() {
                assert_eq!(args[1], "--out");
                assert!(std::path::Path::new(&args[2]).starts_with(&home));
            } else {
                assert_eq!(args, saved);
            }
        }
        std::fs::remove_file(config).unwrap();
        std::fs::remove_dir(home.join(".argolink")).unwrap();
        std::fs::remove_dir(home).unwrap();
    }
}
