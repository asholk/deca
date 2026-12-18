// CLI commands: clap parsing, --param parsing, generate validation, exit codes, JSON output shapes,
// "daemon not running" behaviour, and the daemon HTTP client against a mock.
//
// NOTE: `argolink::commands::daemon_client` must be declared in commands/mod.rs (integration).
use argolink::catalog;
use argolink::commands::daemon_client::DaemonClient;
use argolink::commands::generate::{self, Args as GenArgs, Kind, Progress};
use argolink::commands::{Cli, Command, Context, download, jobs, models, serve, status, usage};
use argolink::config::Config;
use argolink::error::{ApiError, CliError, ErrorCode, exit};
use argolink::output;
use argolink::wire::LocalJob;
use clap::Parser;
use serde_json::{Value, json};
use wiremock::matchers::{header, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn parse(args: &[&str]) -> Cli {
    let mut v = vec!["argolink"];
    v.extend_from_slice(args);
    Cli::try_parse_from(v).unwrap_or_else(|e| panic!("parse {args:?}: {e}"))
}

fn parse_err(args: &[&str]) -> clap::Error {
    let mut v = vec!["argolink"];
    v.extend_from_slice(args);
    Cli::try_parse_from(v).expect_err("must not parse")
}

fn gen_args(prompt: &str, model: &str) -> GenArgs {
    GenArgs { prompt: prompt.into(), model: model.into(), ..Default::default() }
}

// ---------------------------------------------------------------- clap parsing

#[test]
fn parses_simple_commands() {
    assert!(matches!(parse(&["logout"]).command, Command::Logout(a) if !a.force));
    assert!(matches!(parse(&["logout", "--force"]).command, Command::Logout(a) if a.force));
    assert!(matches!(parse(&["whoami"]).command, Command::Whoami(_)));
    assert!(matches!(parse(&["balance"]).command, Command::Balance(_)));
    assert!(matches!(parse(&["token"]).command, Command::Token(_)));
    assert!(matches!(parse(&["jobs"]).command, Command::Jobs(a) if !a.active));
    assert!(matches!(parse(&["jobs", "--active"]).command, Command::Jobs(a) if a.active));
}

#[test]
fn parses_login_serve_usage_models() {
    let Command::Login(a) = parse(&["login", "--server", "https://argo.example.com"]).command else { panic!() };
    assert_eq!(a.server.as_deref(), Some("https://argo.example.com"));
    let Command::Serve(a) = parse(&["serve", "--port", "5000", "--bind", "0.0.0.0"]).command else { panic!() };
    assert_eq!((a.port, a.bind.as_deref()), (Some(5000), Some("0.0.0.0")));
    let Command::Usage(a) = parse(&["usage", "--month", "2026-10"]).command else { panic!() };
    assert_eq!(a.month.as_deref(), Some("2026-10"));
    let Command::Models(a) = parse(&["models", "--kind", "video"]).command else { panic!() };
    assert_eq!(a.kind.as_deref(), Some("video"));
}

#[test]
fn parses_status_and_download() {
    let Command::Status(a) = parse(&["status", "lj_1"]).command else { panic!() };
    assert_eq!(a.id, "lj_1");
    let Command::Download(a) = parse(&["download", "job_1", "--out", "res"]).command else { panic!() };
    assert_eq!((a.id.as_str(), a.out.as_deref()), ("job_1", Some(std::path::Path::new("res"))));
}

#[test]
fn parses_image_command() {
    let cli = parse(&[
        "--json", "image", "кот в космосе", "--model", "nano-banana-2", "--aspect", "16:9", "--resolution", "2k",
        "--quality", "high", "-n", "2", "--ref", "a.png", "--ref", "b.png", "--param", "seed=7", "--out", "o", "--no-wait",
    ]);
    assert!(cli.json);
    let Command::Image(a) = cli.command else { panic!() };
    assert_eq!(a.prompt, "кот в космосе");
    assert_eq!(a.model, "nano-banana-2");
    assert_eq!(a.aspect.as_deref(), Some("16:9"));
    assert_eq!(a.resolution.as_deref(), Some("2k"));
    assert_eq!(a.quality.as_deref(), Some("high"));
    assert_eq!(a.n, Some(2));
    assert_eq!(a.refs.len(), 2);
    assert_eq!(a.params, vec!["seed=7".to_string()]);
    assert!(a.no_wait);
    assert_eq!(a.out.as_deref(), Some(std::path::Path::new("o")));
}

#[test]
fn parses_video_command() {
    let Command::Video(a) = parse(&[
        "video", "волна", "--model", "seedance-2.0", "--duration", "5", "--resolution", "720p", "--no-audio", "--first-frame",
        "f.png",
    ])
    .command
    else {
        panic!()
    };
    assert_eq!(a.duration, Some(5));
    assert!(a.no_audio && !a.audio);
    assert_eq!(a.first_frame.as_deref(), Some(std::path::Path::new("f.png")));
    // --audio and --no-audio exclude each other.
    assert_eq!(
        parse_err(&["video", "x", "--model", "m", "--audio", "--no-audio"]).kind(),
        clap::error::ErrorKind::ArgumentConflict
    );
}

#[test]
fn usage_errors_are_reported_by_clap() {
    // Missing required --model and unknown command are clap usage errors (process exit code 2).
    assert_eq!(parse_err(&["image", "x"]).kind(), clap::error::ErrorKind::MissingRequiredArgument);
    assert_eq!(parse_err(&["frobnicate"]).kind(), clap::error::ErrorKind::InvalidSubcommand);
    assert_eq!(parse_err(&["image", "x", "--model", "m", "-n", "many"]).kind(), clap::error::ErrorKind::ValueValidation);
    // `image x --model m` is a valid command line; the usage error is the missing --model.
    assert_eq!(parse_err(&["image", "x"]).exit_code(), 2);
}

// ---------------------------------------------------------------- --param

#[test]
fn param_values_are_json_with_string_fallback() {
    let p = |s: &str| generate::parse_param(s).unwrap();
    assert_eq!(p("seed=42"), ("seed".into(), json!(42)));
    assert_eq!(p("ratio=0.5"), ("ratio".into(), json!(0.5)));
    assert_eq!(p("generate_audio=true"), ("generate_audio".into(), json!(true)));
    assert_eq!(p("generate_audio=false"), ("generate_audio".into(), json!(false)));
    assert_eq!(p("resolution=2k"), ("resolution".into(), json!("2k")));
    assert_eq!(p("aspect_ratio=16:9"), ("aspect_ratio".into(), json!("16:9")));
    assert_eq!(p("size=1024x1024"), ("size".into(), json!("1024x1024")));
    assert_eq!(p("quality=\"high\""), ("quality".into(), json!("high")));
    assert_eq!(p("list=[1,2]"), ("list".into(), json!([1, 2])));
    // Only the first '=' separates; the rest is the value.
    assert_eq!(p("expr=a=b"), ("expr".into(), json!("a=b")));
    assert_eq!(p("empty="), ("empty".into(), json!("")));
}

#[test]
fn bad_params_are_usage_errors() {
    for bad in ["novalue", "=5", "  =x"] {
        let err = generate::parse_param(bad).unwrap_err();
        assert!(matches!(err, CliError::Usage(_)), "{bad}");
        assert_eq!(err.exit_code(), exit::USAGE);
    }
}

#[test]
fn repeated_param_keeps_last_value() {
    let m = generate::parse_params(&["n=1".into(), "n=3".into(), "a=true".into()]).unwrap();
    assert_eq!(m.get("n"), Some(&json!(3)));
    assert_eq!(m.get("a"), Some(&json!(true)));
}

// ---------------------------------------------------------------- exit codes / JSON errors

#[test]
fn exit_codes_follow_the_contract() {
    let api = |c: ErrorCode| CliError::Api(ApiError::new(c, "x"));
    assert_eq!(api(ErrorCode::NotSignedIn).exit_code(), exit::NOT_SIGNED_IN);
    assert_eq!(api(ErrorCode::Unauthorized).exit_code(), 4);
    for c in [
        ErrorCode::InsufficientBalance,
        ErrorCode::MonthlyLimitExceeded,
        ErrorCode::NoCompany,
        ErrorCode::NoCompanyKey,
        ErrorCode::CompanyArchived,
    ] {
        assert_eq!(api(c).exit_code(), exit::BUDGET, "{c}");
    }
    assert_eq!(api(ErrorCode::ServerUnreachable).exit_code(), exit::SERVER_UNREACHABLE);
    assert_eq!(api(ErrorCode::InternalError).exit_code(), exit::ERROR);
    assert_eq!(CliError::Usage("x".into()).exit_code(), exit::USAGE);
    assert_eq!(CliError::AlreadyRunning.exit_code(), exit::ALREADY_RUNNING);
    assert_eq!(CliError::DaemonNotRunning.exit_code(), exit::NOT_SIGNED_IN);
    assert_eq!(CliError::JobFailed("x".into()).exit_code(), exit::JOB_FAILED);
    assert_eq!(CliError::OutcomeUnknown("x".into()).exit_code(), exit::OUTCOME_UNKNOWN);
    assert_eq!(CliError::Other(anyhow::anyhow!("x")).exit_code(), exit::ERROR);
}

#[test]
fn json_error_codes_and_messages() {
    assert_eq!(output::error_code(&CliError::Api(ApiError::new(ErrorCode::InsufficientBalance, "m"))), "insufficient_balance");
    assert_eq!(output::error_code(&CliError::Usage("m".into())), "invalid_params");
    assert_eq!(output::error_code(&CliError::DaemonNotRunning), "daemon_not_running");
    assert_eq!(output::error_code(&CliError::AlreadyRunning), "already_running");
    assert_eq!(output::error_code(&CliError::JobFailed("m".into())), "job_failed");
    assert_eq!(output::error_code(&CliError::OutcomeUnknown("m".into())), "outcome_unknown");
    assert_eq!(output::error_code(&CliError::Other(anyhow::anyhow!("m"))), "internal_error");

    let hint = output::error_message(&CliError::DaemonNotRunning);
    assert!(hint.contains("argolink serve"), "{hint}");
    let signed_out = output::error_message(&CliError::Api(ApiError::new(ErrorCode::NotSignedIn, "Вы не вошли")));
    assert!(signed_out.contains("Вы не вошли") && signed_out.contains("argolink login"));
    // anyhow chains are shown with their causes.
    let other = CliError::Other(anyhow::anyhow!("причина").context("контекст"));
    assert_eq!(output::error_message(&other), "контекст: причина");
}

#[test]
fn money_and_table_formatting() {
    assert_eq!(output::short_usd(60_000), "$0.06");
    assert_eq!(output::short_usd(87_400), "$0.0874");
    assert_eq!(output::short_usd(1_000_000), "$1.00");
    assert_eq!(output::short_usd(12_500_000), "$12.50");
    assert_eq!(output::short_usd(3), "$0.000003");
    assert_eq!(output::short_usd(-250_000), "-$0.25");
    assert_eq!(output::approx_usd(60_000), "≈ $0.06");
    assert_eq!(output::short_money_str("0.060000"), "$0.06");
    assert_eq!(output::short_money_str("oops"), "oops");

    let t = output::render_table(&["А", "Б"], &[vec!["длинное".into(), "1".into()], vec!["x".into(), "22".into()]]);
    let lines: Vec<&str> = t.lines().collect();
    assert_eq!(lines.len(), 3);
    // Columns are aligned by characters, not bytes.
    let col = |l: &str| l.chars().position(|c| c == '1' || c == '2' || c == 'Б').unwrap();
    assert_eq!(col(lines[0]), col(lines[1]));
    assert_eq!(col(lines[1]), col(lines[2]));
}

// ---------------------------------------------------------------- models

#[test]
fn models_listing_from_embedded_catalog() {
    let cat = catalog::embedded().unwrap();
    assert_eq!(models::select(&cat, None).len(), cat.models.len());
    let videos = models::select(&cat, Some("video"));
    assert!(!videos.is_empty() && videos.iter().all(|m| m.kind == "video"));
    let m = cat.model("nano-banana-2").unwrap();
    assert_eq!(models::price_hint(m), "$0.02–0.025 / изобр.");
    let hint = models::params_hint(m);
    assert!(hint.contains("resolution=") && hint.contains("aspect_ratio"), "{hint}");
    assert!(hint.ends_with("ref"));
    let v = cat.model("seedance-2.0").unwrap();
    assert!(models::price_hint(v).ends_with("/ сек"));
    let table = models::render(&models::select(&cat, Some("image")));
    assert!(table.starts_with("МОДЕЛЬ"));
    assert!(table.contains("nano-banana-2"));
}

#[tokio::test]
async fn models_run_rejects_unknown_kind() {
    let dir = tempfile::tempdir().unwrap();
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: true };
    let err = models::run(&ctx, models::Args { kind: Some("audio".into()) }).await.unwrap_err();
    assert_eq!(err.exit_code(), exit::USAGE);
}

// ---------------------------------------------------------------- generate: validation

#[test]
fn prepare_builds_params_and_estimate() {
    let cat = catalog::embedded().unwrap();
    let mut a = gen_args("кот", "nano-banana-2");
    a.aspect = Some("16:9".into());
    a.resolution = Some("2k".into());
    a.n = Some(2);
    a.params = vec!["seed=7".into()];
    // `seed` is not a nano-banana parameter: unknown_param -> usage error.
    let err = generate::prepare(&cat, Kind::Image, &a).unwrap_err();
    assert!(matches!(&err, CliError::Usage(m) if m.contains("nano-banana-2")), "{err}");
    assert_eq!(err.exit_code(), exit::USAGE);

    a.params.clear();
    let p = generate::prepare(&cat, Kind::Image, &a).unwrap();
    assert_eq!(p.model, "nano-banana-2");
    assert_eq!(p.prompt, "кот");
    assert_eq!(p.params.get("aspect_ratio"), Some(&json!("16:9")));
    assert_eq!(p.params.get("resolution"), Some(&json!("2k")));
    assert_eq!(p.params.get("n"), Some(&json!(2)));
    assert!(!p.params.contains_key("prompt"));
    assert!(p.references.is_empty());
    // 2 images at the 2k tier ($0.02 each).
    assert_eq!(p.estimate_micros, 40_000);
    assert_eq!(output::approx_usd(p.estimate_micros), "≈ $0.04");
}

#[test]
fn prepare_video_flags_become_params() {
    let cat = catalog::embedded().unwrap();
    let mut a = gen_args("волна", "seedance-2.0");
    a.duration = Some(5);
    a.resolution = Some("720p".into());
    a.no_audio = true;
    let p = generate::prepare(&cat, Kind::Video, &a).unwrap();
    assert_eq!(p.params.get("duration"), Some(&json!(5)));
    assert_eq!(p.params.get("generate_audio"), Some(&json!(false)));
    // 5 s x $0.129/s.
    assert_eq!(p.estimate_micros, 645_000);
    a.no_audio = false;
    a.audio = true;
    let p = generate::prepare(&cat, Kind::Video, &a).unwrap();
    assert_eq!(p.params.get("generate_audio"), Some(&json!(true)));
}

#[test]
fn prepare_rejects_bad_input_with_usage_errors() {
    let cat = catalog::embedded().unwrap();
    let usage = |a: &GenArgs, k: Kind| match generate::prepare(&cat, k, a) {
        Err(CliError::Usage(m)) => m,
        other => panic!("expected usage error, got {other:?}"),
    };

    assert!(usage(&gen_args("   ", "nano-banana-2"), Kind::Image).contains("Пустой"));
    assert!(usage(&gen_args("x", "no-such-model"), Kind::Image).contains("Неизвестная модель"));
    // Video model through `image` and vice versa.
    assert!(usage(&gen_args("x", "seedance-2.0"), Kind::Image).contains("argolink video"));
    assert!(usage(&gen_args("x", "nano-banana-2"), Kind::Video).contains("argolink image"));

    // Value outside the model's enum.
    let mut a = gen_args("x", "nano-banana-2");
    a.resolution = Some("9k".into());
    assert!(usage(&a, Kind::Image).contains("resolution"));

    // Out of range count.
    let mut a = gen_args("x", "nano-banana-2");
    a.n = Some(99);
    assert!(!usage(&a, Kind::Image).is_empty());

    // Video-only flags on `image`, image-only flags on `video`.
    let mut a = gen_args("x", "nano-banana-2");
    a.duration = Some(5);
    assert!(usage(&a, Kind::Image).contains("--duration"));
    let mut a = gen_args("x", "seedance-2.0");
    a.n = Some(2);
    assert!(usage(&a, Kind::Video).contains("-n"));

    // Flag and --param for the same parameter.
    let mut a = gen_args("x", "nano-banana-2");
    a.resolution = Some("2k".into());
    a.params = vec!["resolution=1k".into()];
    assert!(usage(&a, Kind::Image).contains("resolution"));

    // prompt / image fields cannot come from --param.
    let mut a = gen_args("x", "nano-banana-2");
    a.params = vec!["prompt=y".into()];
    assert!(usage(&a, Kind::Image).contains("prompt"));
    let mut a = gen_args("x", "nano-banana-2");
    a.params = vec!["images=[\"data:image/png;base64,AA==\"]".into()];
    assert!(usage(&a, Kind::Image).contains("--ref"));

    // Unknown parameter lists the model's own.
    let mut a = gen_args("x", "nano-banana-2");
    a.params = vec!["bogus=1".into()];
    assert!(usage(&a, Kind::Image).contains("Параметры этой модели"));
}

#[test]
fn prepare_checks_reference_files() {
    let cat = catalog::embedded().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let ref_a = dir.path().join("a.png");
    let frame = dir.path().join("frame.png");
    std::fs::write(&ref_a, b"png").unwrap();
    std::fs::write(&frame, b"png").unwrap();

    // Missing file -> usage error.
    let mut a = gen_args("x", "nano-banana-2");
    a.refs = vec![dir.path().join("missing.png")];
    assert!(matches!(generate::prepare(&cat, Kind::Image, &a), Err(CliError::Usage(m)) if m.contains("не найден")));

    // Existing file -> absolute path reference, no image field in params.
    a.refs = vec![ref_a.clone()];
    let p = generate::prepare(&cat, Kind::Image, &a).unwrap();
    assert_eq!(p.references.len(), 1);
    assert!(std::path::Path::new(p.references[0].path.as_deref().unwrap()).is_absolute());
    assert_eq!(p.references[0].name.as_deref(), Some("a.png"));
    assert!(!p.params.contains_key("images"));

    // The first frame goes into the model's single-image field.
    let mut v = gen_args("x", "seedance-2.0");
    v.first_frame = Some(frame.clone());
    let p = generate::prepare(&cat, Kind::Video, &v).unwrap();
    assert_eq!(p.references.len(), 1);
    assert_eq!(p.references[0].name.as_deref(), Some("frame.png"));
    assert_eq!(p.references[0].field.as_deref(), Some("start_image"));
    // The catalog forbids start_image together with reference_images (notWith): a usage error, no daemon call.
    v.refs = vec![ref_a.clone()];
    assert!(matches!(generate::prepare(&cat, Kind::Video, &v), Err(CliError::Usage(m)) if m.contains("reference_images")));
    // Model without a single-image field refuses the first frame.
    let mut v = gen_args("x", "wan-3-prime");
    v.first_frame = Some(frame);
    assert!(matches!(generate::prepare(&cat, Kind::Video, &v), Err(CliError::Usage(m)) if m.contains("первый кадр")));
}

// ---------------------------------------------------------------- job classification

fn local_job(phase: &str, server_state: Value, active: bool, download: &str, error: Value) -> LocalJob {
    serde_json::from_value(json!({
        "id": "lj_01J00000000000000000000000",
        "sessionId": "chs_01J00000000000000000000000",
        "entryId": "ent_01J00000000000000000000000",
        "serverJobId": "job_01J00000000000000000000000",
        "model": "nano-banana-2",
        "kind": "image",
        "phase": phase,
        "serverState": server_state,
        "active": active,
        "progress": 40,
        "etaSeconds": 12,
        "estimate": "0.040000",
        "cost": null,
        "download": { "state": download, "done": 0, "total": 0, "attempts": 0, "error": null },
        "error": error,
        "createdAt": "2026-10-28T10:00:00.000Z",
        "updatedAt": "2026-10-28T10:00:05.000Z"
    }))
    .expect("LocalJob")
}

fn failed(p: Progress) -> CliError {
    match p {
        Progress::Failed(e) => e,
        other => panic!("expected Failed, got {other:?}"),
    }
}

#[test]
fn classify_maps_job_outcomes_to_exit_codes() {
    let running = local_job("tracking", json!("pending"), true, "none", Value::Null);
    assert!(matches!(generate::classify(&running), Progress::Running));
    assert_eq!(generate::progress_text(&running), "выполняется 40% (осталось ~12 с)");

    let done = local_job("finished", json!("succeeded"), false, "done", Value::Null);
    assert!(matches!(generate::classify(&done), Progress::Done));

    let failed_job = local_job(
        "finished",
        json!("failed"),
        false,
        "none",
        json!({ "code": "upstream_error", "message": "Провайдер отказал" }),
    );
    let e = failed(generate::classify(&failed_job));
    assert_eq!(e.exit_code(), exit::JOB_FAILED);
    assert!(e.to_string().contains("Провайдер отказал"));

    let expired = local_job("finished", json!("expired"), false, "none", Value::Null);
    assert_eq!(failed(generate::classify(&expired)).exit_code(), exit::JOB_FAILED);
    let canceled = local_job("canceled", Value::Null, false, "none", Value::Null);
    assert_eq!(failed(generate::classify(&canceled)).exit_code(), exit::JOB_FAILED);

    let rejected_budget = local_job(
        "rejected",
        Value::Null,
        false,
        "none",
        json!({ "code": "insufficient_balance", "message": "Недостаточно средств" }),
    );
    assert_eq!(failed(generate::classify(&rejected_budget)).exit_code(), exit::BUDGET);
    let rejected_other = local_job("rejected", Value::Null, false, "none", json!({ "code": "invalid_params", "message": "плохо" }));
    assert_eq!(failed(generate::classify(&rejected_other)).exit_code(), exit::JOB_FAILED);

    let unknown = local_job("finished", json!("outcome_unknown"), false, "none", Value::Null);
    assert_eq!(failed(generate::classify(&unknown)).exit_code(), exit::OUTCOME_UNKNOWN);

    let unstored = local_job(
        "finished",
        json!("outcome_unknown"),
        false,
        "none",
        json!({ "code": "outcome_unknown", "message": "ArgoLink выполнил задачу, но результаты не удалось сохранить" }),
    );
    let error = failed(generate::classify(&unstored));
    assert_eq!(error.exit_code(), exit::OUTCOME_UNKNOWN);
    assert!(error.to_string().contains("результаты не удалось сохранить"));
    assert!(error.to_string().contains("Сохранение в выбранную папку не началось"));

    // The generation was paid but the download failed: not "job failed", and it names the retry command.
    // The runner leaves such a job in phase `downloading` (inactive); `finished` is accepted as well.
    for phase in ["downloading", "finished"] {
        let dl_failed = local_job(phase, json!("succeeded"), false, "failed", Value::Null);
        let e = failed(generate::classify(&dl_failed));
        assert!(matches!(&e, CliError::Api(a) if a.code == ErrorCode::DownloadFailed), "{phase}");
        assert!(e.to_string().contains("argolink download"));

        let dl_expired = local_job(phase, json!("succeeded"), false, "expired", Value::Null);
        let e = failed(generate::classify(&dl_expired));
        assert!(matches!(&e, CliError::Api(a) if a.code == ErrorCode::AssetExpired), "{phase}");
    }
    // Still downloading: running.
    let downloading = local_job("downloading", json!("succeeded"), true, "downloading", Value::Null);
    assert!(matches!(generate::classify(&downloading), Progress::Running));
    // The daemon stopped following the job (other account): failed, never "running" forever.
    let lost = local_job("finished", json!("pending"), false, "none", json!({ "code": "forbidden", "message": "другая учётная запись" }));
    assert!(failed(generate::classify(&lost)).to_string().contains("другая учётная запись"));
}

#[test]
fn job_and_status_rendering() {
    let job = local_job("tracking", json!("pending"), true, "none", Value::Null);
    let table = jobs::render(std::slice::from_ref(&job));
    assert!(table.contains("lj_01J00000000000000000000000") && table.contains("выполняется") && table.contains("≈ $0.04"));
    let text = status::render(&job);
    assert!(text.contains("Модель: nano-banana-2") && text.contains("Ход: 40%") && text.contains("Осталось примерно: 12 с"));
}

// ---------------------------------------------------------------- small helpers

#[test]
fn usage_month_validation() {
    assert!(usage::valid_month("2026-10"));
    assert!(usage::valid_month("2026-01"));
    for bad in ["2026-13", "2026-00", "26-10", "2026/10", "2026-1", "abcd-10", "2026-10-01", ""] {
        assert!(!usage::valid_month(bad), "{bad}");
    }
}

#[test]
fn serve_overrides_and_addr_in_use() {
    let mut cfg = Config::generate();
    serve::apply_overrides(&mut cfg, &serve::Args { port: Some(5555), bind: None }).unwrap();
    assert_eq!(cfg.port, 5555);
    assert!(!cfg.allow_remote);
    serve::apply_overrides(&mut cfg, &serve::Args { port: None, bind: Some("0.0.0.0".into()) }).unwrap();
    assert!(cfg.allow_remote && cfg.bind == "0.0.0.0");
    assert!(serve::apply_overrides(&mut cfg, &serve::Args { port: None, bind: Some("not-an-ip".into()) }).is_err());
    assert!(serve::apply_overrides(&mut cfg, &serve::Args { port: Some(0), bind: None }).is_err());

    let io = std::io::Error::from(std::io::ErrorKind::AddrInUse);
    assert!(serve::is_addr_in_use(&anyhow::Error::new(io).context("bind")));
    assert!(!serve::is_addr_in_use(&anyhow::anyhow!("other")));
}

#[test]
fn login_server_resolution() {
    use argolink::commands::login::resolve_server;
    let mut cfg = Config::generate();
    assert!(matches!(resolve_server(None, &cfg), Err(CliError::Usage(_))));
    assert_eq!(resolve_server(Some("https://a.example.com/"), &cfg).unwrap(), "https://a.example.com");
    assert!(matches!(resolve_server(Some("ftp://a"), &cfg), Err(CliError::Usage(_))));
    assert!(matches!(resolve_server(Some("not a url"), &cfg), Err(CliError::Usage(_))));
    cfg.server_url = Some("http://localhost:3000".into());
    assert_eq!(resolve_server(None, &cfg).unwrap(), "http://localhost:3000");
    assert_eq!(resolve_server(Some("https://b.example.com"), &cfg).unwrap(), "https://b.example.com");
}

#[test]
fn generate_output_json_shape() {
    let out = generate::GenerateOutput {
        session_id: "chs_1".into(),
        local_job_id: "lj_1".into(),
        job_id: Some("job_1".into()),
        status: "done".into(),
        estimate: Some("0.040000".into()),
        cost: None,
        files: vec!["a.png".into()],
    };
    assert_eq!(
        serde_json::to_value(&out).unwrap(),
        json!({
            "sessionId": "chs_1", "localJobId": "lj_1", "jobId": "job_1", "status": "done",
            "estimate": "0.040000", "cost": null, "files": ["a.png"]
        })
    );
}

// ---------------------------------------------------------------- daemon not running

/// A config in a temp dir whose port nobody listens on.
fn config_with_unused_port() -> (tempfile::TempDir, Config) {
    let dir = tempfile::tempdir().unwrap();
    let port = {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        l.local_addr().unwrap().port()
    };
    let mut cfg = Config::load_or_create(dir.path()).unwrap();
    cfg.port = port;
    cfg.save(dir.path()).unwrap();
    (dir, cfg)
}

#[tokio::test]
async fn generate_without_daemon_exits_4() {
    let (dir, _cfg) = config_with_unused_port();
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: false };
    let err = generate::run(&ctx, Kind::Image, gen_args("кот", "nano-banana-2")).await.unwrap_err();
    assert!(matches!(err, CliError::DaemonNotRunning), "{err:?}");
    assert_eq!(err.exit_code(), exit::NOT_SIGNED_IN);
    assert!(output::error_message(&err).contains("argolink serve"));

    let err = generate::run(&ctx, Kind::Video, gen_args("волна", "seedance-2.0")).await.unwrap_err();
    assert_eq!(err.exit_code(), 4);
}

#[tokio::test]
async fn job_commands_without_daemon_exit_4() {
    let (dir, _cfg) = config_with_unused_port();
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: true };
    let e = jobs::run(&ctx, jobs::Args { active: true, ..Default::default() }).await.unwrap_err();
    assert_eq!(e.exit_code(), 4);
    let e = status::run(&ctx, status::Args { id: "lj_1".into(), ..Default::default() }).await.unwrap_err();
    assert_eq!(e.exit_code(), 4);
    let e = download::run(&ctx, download::Args { id: "lj_1".into(), out: None, ..Default::default() }).await.unwrap_err();
    assert_eq!(e.exit_code(), 4);
}

#[tokio::test]
async fn usage_run_validates_month_before_any_network() {
    let (dir, _cfg) = config_with_unused_port();
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: true };
    let e = usage::run(&ctx, usage::Args { month: Some("2026-99".into()) }).await.unwrap_err();
    assert_eq!(e.exit_code(), exit::USAGE);
}

// ---------------------------------------------------------------- daemon client over HTTP

fn health_body() -> Value {
    json!({
        "ok": true, "version": "0.1.0", "apiVersion": 1, "pid": 1, "machineId": "0123456789abcdef",
        "hostname": "pc", "signedIn": true,
        "user": { "id": "usr_1", "email": "a@b.c", "name": "A" }, "serverUrl": "https://argo.example.com"
    })
}

#[tokio::test]
async fn daemon_client_health_and_bearer() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/health")).respond_with(ResponseTemplate::new(200).set_body_json(health_body())).mount(&server).await;
    Mock::given(method("GET"))
        .and(path("/api/jobs"))
        .and(header("authorization", "Bearer tok123"))
        .and(query_param("active", "true"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [] })))
        .mount(&server)
        .await;

    let client = DaemonClient::with_base(server.uri(), "tok123").unwrap();
    let h = client.health().await.unwrap();
    assert!(h.signed_in && h.api_version == 1);
    assert!(client.is_running().await);
    let list = client.jobs(&argolink::wire::JobsQuery { session_id: None, active: Some(true) }).await.unwrap();
    assert!(list.items.is_empty());
}

#[tokio::test]
async fn daemon_client_maps_error_envelopes() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/budget"))
        .respond_with(ResponseTemplate::new(409).set_body_json(json!({ "error": { "code": "not_signed_in", "message": "Войдите" } })))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/jobs/lj_x"))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({ "error": { "code": "job_not_found", "message": "Нет такой задачи" } })))
        .mount(&server)
        .await;

    let client = DaemonClient::with_base(server.uri(), "t").unwrap();
    let e = client.me().await.unwrap_err();
    assert!(matches!(&e, CliError::Api(a) if a.code == ErrorCode::NotSignedIn));
    assert_eq!(e.exit_code(), exit::NOT_SIGNED_IN);
    let e = client.job("lj_x").await.unwrap_err();
    assert!(matches!(&e, CliError::Api(a) if a.code == ErrorCode::JobNotFound));
}

#[tokio::test]
async fn daemon_client_refused_connection_is_not_running() {
    let (_dir, cfg) = config_with_unused_port();
    let client = DaemonClient::new(&cfg).unwrap();
    assert_eq!(client.base(), format!("http://127.0.0.1:{}", cfg.port));
    assert!(matches!(client.health().await, Err(CliError::DaemonNotRunning)));
    assert!(!client.is_running().await);
}

#[tokio::test]
async fn daemon_client_rejects_foreign_listener_and_old_api() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/health")).respond_with(ResponseTemplate::new(200).set_body_string("hello")).mount(&server).await;
    let client = DaemonClient::with_base(server.uri(), "t").unwrap();
    assert!(matches!(client.health().await, Err(CliError::Other(_))));

    let server = MockServer::start().await;
    let mut body = health_body();
    body["apiVersion"] = json!(2);
    Mock::given(method("GET")).and(path("/health")).respond_with(ResponseTemplate::new(200).set_body_json(body)).mount(&server).await;
    let client = DaemonClient::with_base(server.uri(), "t").unwrap();
    assert!(matches!(client.health().await, Err(CliError::Other(_))));
}

#[tokio::test]
async fn find_job_by_server_id_scans_the_list() {
    let server = MockServer::start().await;
    let job = serde_json::to_value(local_job("finished", json!("succeeded"), false, "done", Value::Null)).unwrap();
    Mock::given(method("GET")).and(path("/api/jobs")).respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [job] }))).mount(&server).await;
    let client = DaemonClient::with_base(server.uri(), "t").unwrap();
    let found = client.find_job("job_01J00000000000000000000000").await.unwrap();
    assert_eq!(found.id, "lj_01J00000000000000000000000");
    let e = client.find_job("job_missing").await.unwrap_err();
    assert!(matches!(&e, CliError::Api(a) if a.code == ErrorCode::JobNotFound));
}
