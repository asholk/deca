// `status --inputs` / `download --inputs`: resolving the user entry of a job through the daemon feed, rendering,
// exporting to disk, file name sanitizing, clap parsing. The daemon is a wiremock server.
use argolink::commands::daemon_client::DaemonClient;
use argolink::commands::inputs::{self, UNAVAILABLE_MESSAGE};
use argolink::commands::{Cli, Command, Context, download, status};
use argolink::config::Config;
use argolink::error::CliError;
use argolink::output;
use clap::Parser;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use wiremock::matchers::{method, path, query_param, query_param_is_missing};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SESSION: &str = "chs_01J00000000000000000000000";

fn parse(args: &[&str]) -> Cli {
    let mut v = vec!["argolink"];
    v.extend_from_slice(args);
    Cli::try_parse_from(v).unwrap_or_else(|e| panic!("parse {args:?}: {e}"))
}

fn health_body() -> Value {
    json!({
        "ok": true, "version": "0.1.0", "apiVersion": 1, "pid": 1, "machineId": "0123456789abcdef",
        "hostname": "pc", "signedIn": true,
        "user": { "id": "usr_1", "email": "a@b.c", "name": "A" }, "serverUrl": "https://argo.example.com"
    })
}

fn job_json(local: &str, entry: &str, server: Option<&str>) -> Value {
    json!({
        "id": local, "sessionId": SESSION, "entryId": entry, "serverJobId": server,
        "model": "nano-banana-2", "kind": "image", "phase": "canceled", "serverState": null, "active": false,
        "progress": 0, "etaSeconds": null, "estimate": "0.040000", "cost": null,
        "download": { "state": "none", "done": 0, "total": 0, "attempts": 0, "error": null },
        "error": null, "createdAt": "2026-10-28T10:00:00.000Z", "updatedAt": "2026-10-28T10:00:05.000Z"
    })
}

fn user_entry(id: &str, text: &str, refs: Value) -> Value {
    json!({
        "id": id, "seq": 1, "role": "user", "ts": 1_700_000_000_000i64, "text": text,
        "model": "nano-banana-2", "params": { "aspect": "16:9", "n": 1 }, "references": refs
    })
}

fn assistant_entry(id: &str, user: Option<&str>, server: &str) -> Value {
    let mut v = json!({ "id": id, "seq": 2, "role": "assistant", "ts": 1_700_000_001_000i64, "text": "", "jobId": server });
    if let Some(u) = user {
        v["userEntryId"] = json!(u);
    }
    v
}

fn page(entries: Vec<Value>, cursor: &str, has_more: bool) -> Value {
    json!({
        "sessionId": SESSION,
        "session": {
            "id": SESSION, "title": "t", "projectName": null, "defaults": { "model": null, "params": {} },
            "createdAt": "2026-10-28T10:00:00.000Z", "updatedAt": "2026-10-28T10:00:00.000Z", "entryCount": 0, "activeJobs": 0
        },
        "entries": entries, "cursor": cursor, "hasMore": has_more, "reset": false
    })
}

fn reference(name: &str, field: &str, r: &str) -> Value {
    json!({ "name": name, "mime": "image/png", "vaultPath": null, "ref": r, "field": field })
}

async fn mount_jobs(server: &MockServer, jobs: &[Value]) {
    for j in jobs {
        let id = j["id"].as_str().unwrap().to_string();
        Mock::given(method("GET"))
            .and(path(format!("/api/jobs/{id}")))
            .respond_with(ResponseTemplate::new(200).set_body_json(j))
            .mount(server)
            .await;
    }
    Mock::given(method("GET"))
        .and(path("/api/jobs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": jobs })))
        .mount(server)
        .await;
    // Unknown ids fall back to a scan of the session feeds.
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [session_info_json(SESSION)] })))
        .mount(server)
        .await;
}

async fn mount_single_page(server: &MockServer, entries: Vec<Value>) {
    Mock::given(method("GET"))
        .and(path(format!("/api/sessions/{SESSION}/events")))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(entries, "c1", false)))
        .mount(server)
        .await;
}

async fn mount_asset(server: &MockServer, r: &str, bytes: &[u8]) {
    Mock::given(method("GET"))
        .and(path(format!("/api/sessions/{SESSION}/assets/{r}")))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(bytes.to_vec()))
        .mount(server)
        .await;
}

fn client(server: &MockServer) -> DaemonClient {
    DaemonClient::with_base(server.uri(), "tok").unwrap()
}

fn sha(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Config dir whose daemon port points at the mock server.
fn config_for(server: &MockServer) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = Config::load_or_create(dir.path()).unwrap();
    cfg.port = server.address().port();
    cfg.save(dir.path()).unwrap();
    dir
}

fn assert_unavailable(err: &CliError) {
    assert_eq!(output::error_message(err), UNAVAILABLE_MESSAGE, "{err:?}");
}

// ---------------------------------------------------------------- clap

#[test]
fn parses_inputs_flag() {
    let Command::Status(a) = parse(&["status", "lj_1", "--inputs"]).command else { panic!() };
    assert!(a.inputs && a.id == "lj_1");
    let Command::Status(a) = parse(&["status", "lj_1"]).command else { panic!() };
    assert!(!a.inputs);
    let Command::Download(a) = parse(&["download", "job_1", "--inputs", "--out", "dir"]).command else { panic!() };
    assert!(a.inputs && a.out.as_deref() == Some(std::path::Path::new("dir")));
    let Command::Download(a) = parse(&["download", "job_1"]).command else { panic!() };
    assert!(!a.inputs);
}

// ---------------------------------------------------------------- resolving

#[tokio::test]
async fn resolves_by_local_and_server_id() {
    let server = MockServer::start().await;
    let job = job_json("lj_A", "ent_a", Some("job_A"));
    mount_jobs(&server, &[job]).await;
    mount_single_page(
        &server,
        vec![
            user_entry("ent_u", "кот в космосе", json!([reference("env_01.png", "reference_images", "ref-aaaa")])),
            assistant_entry("ent_a", Some("ent_u"), "job_A"),
        ],
    )
    .await;
    let c = client(&server);
    for id in ["lj_A", "job_A"] {
        let (job, found) = inputs::resolve(&c, id).await.unwrap();
        assert_eq!(job.expect("job is listed").id, "lj_A");
        assert_eq!(found.user_entry_id, "ent_u");
        assert_eq!(found.prompt, "кот в космосе");
        assert_eq!(found.model, "nano-banana-2");
        assert_eq!(found.job_id.as_deref(), Some("job_A"));
        assert_eq!(found.params["aspect"], "16:9");
        assert_eq!(found.references.len(), 1);
        assert_eq!((found.references[0].n, found.references[0].r#ref.as_str()), (1, "ref-aaaa"));
        assert_eq!(found.references[0].field.as_deref(), Some("reference_images"));
    }
}

#[tokio::test]
async fn association_across_pages_with_several_generations() {
    let server = MockServer::start().await;
    let ev = format!("/api/sessions/{SESSION}/events");
    // Page 1 has no `after`; page 2 is requested with the cursor of page 1.
    Mock::given(method("GET"))
        .and(path(&ev))
        .and(query_param_is_missing("after"))
        .and(query_param("limit", "1000"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(
            vec![
                user_entry("ent_u1", "первый", json!([])),
                user_entry("ent_u2", "второй", json!([reference("b.png", "reference_images", "ref-bbbb")])),
                assistant_entry("ent_a1", Some("ent_u1"), "job_1"),
            ],
            "c1",
            true,
        )))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(&ev))
        .and(query_param("after", "c1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(
            vec![
                user_entry("ent_u3", "третий", json!([])),
                // The previous entry in the feed is u3, but the link says u2: adjacency must not be used.
                assistant_entry("ent_a2", Some("ent_u2"), "job_2"),
                assistant_entry("ent_a3", Some("ent_u3"), "job_3"),
            ],
            "c2",
            false,
        )))
        .mount(&server)
        .await;
    let jobs = [
        job_json("lj_1", "ent_a1", Some("job_1")),
        job_json("lj_2", "ent_a2", Some("job_2")),
        job_json("lj_3", "ent_a3", Some("job_3")),
    ];
    mount_jobs(&server, &jobs).await;
    let c = client(&server);
    let (_, i1) = inputs::resolve(&c, "lj_1").await.unwrap();
    let (_, i2) = inputs::resolve(&c, "job_2").await.unwrap();
    let (_, i3) = inputs::resolve(&c, "lj_3").await.unwrap();
    assert_eq!((i1.prompt.as_str(), i1.references.len()), ("первый", 0));
    assert_eq!((i2.prompt.as_str(), i2.references.len()), ("второй", 1));
    assert_eq!(i3.prompt, "третий");
}

#[tokio::test]
async fn upserts_entries_by_id_and_stops_when_cursor_does_not_advance() {
    let server = MockServer::start().await;
    let ev = format!("/api/sessions/{SESSION}/events");
    // The same cursor and has_more=true forever: must not loop; the later copy of ent_u wins.
    Mock::given(method("GET"))
        .and(path(&ev))
        .and(query_param_is_missing("after"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(vec![user_entry("ent_u", "старый", json!([]))], "c1", true)))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(&ev))
        .and(query_param("after", "c1"))
        .respond_with(ResponseTemplate::new(200).set_body_json(page(
            vec![user_entry("ent_u", "новый", json!([])), assistant_entry("ent_a", Some("ent_u"), "job_A")],
            "c1",
            true,
        )))
        .mount(&server)
        .await;
    let entries = inputs::fetch_entries(&client(&server), SESSION).await.unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries.iter().find(|e| e.id == "ent_u").unwrap().text, "новый");
}

#[tokio::test]
async fn missing_link_reports_unavailable() {
    let server = MockServer::start().await;
    mount_jobs(
        &server,
        &[
            job_json("lj_nolink", "ent_a", Some("job_x")),
            job_json("lj_nofeed", "ent_zzz", Some("job_y")),
            job_json("lj_baduser", "ent_b", Some("job_z")),
        ],
    )
    .await;
    mount_single_page(
        &server,
        vec![
            user_entry("ent_u", "запрос", json!([])),
            // Assistant without user_entry_id although the previous entry is a user one.
            assistant_entry("ent_a", None, "job_x"),
            // user_entry_id points to an entry that is not in the feed.
            assistant_entry("ent_b", Some("ent_gone"), "job_z"),
        ],
    )
    .await;
    let c = client(&server);
    for id in ["lj_nolink", "lj_nofeed", "lj_baduser"] {
        assert_unavailable(&inputs::resolve(&c, id).await.unwrap_err());
    }
    // Unknown server job id.
    assert_unavailable(&inputs::resolve(&c, "job_unknown").await.unwrap_err());
}

#[tokio::test]
async fn unknown_local_job_reports_unavailable() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/jobs/lj_gone"))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({ "error": { "code": "job_not_found", "message": "нет" } })))
        .mount(&server)
        .await;
    mount_jobs(&server, &[]).await;
    mount_single_page(&server, vec![user_entry("ent_u", "q", json!([]))]).await;
    assert_unavailable(&inputs::resolve(&client(&server), "lj_gone").await.unwrap_err());
}

// ---------------------------------------------------------------- rendering

fn sample_inputs() -> inputs::JobInputs {
    inputs::JobInputs {
        job_id: Some("job_A".into()),
        local_job_id: "lj_A".into(),
        session_id: SESSION.into(),
        user_entry_id: "ent_u".into(),
        model: "nano-banana-2".into(),
        created_at: "2026-10-28T10:00:00.000Z".into(),
        prompt: "строка 1\nстрока 2".into(),
        params: json!({ "aspect": "16:9" }),
        references: vec![
            inputs::InputReference {
                n: 1,
                name: "env_01.png".into(),
                field: Some("reference_images".into()),
                r#ref: "ref-aaaa".into(),
                mime: "image/png".into(),
            },
            inputs::InputReference { n: 2, name: "x.png".into(), field: None, r#ref: "ref-bbbb".into(), mime: "image/png".into() },
        ],
    }
}

#[test]
fn render_text_and_json() {
    let text = inputs::render(&sample_inputs());
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines[0], "Задача: lj_A");
    assert_eq!(lines[1], "Серверная задача: job_A");
    assert_eq!(lines[2], "Модель: nano-banana-2");
    assert_eq!(lines[3], "Создана: 2026-10-28T10:00:00.000Z");
    assert_eq!(lines[4], r#"Параметры: {"aspect":"16:9"}"#);
    assert_eq!(lines[5], "Референсы:");
    assert_eq!(lines[6], "  1. reference_images  env_01.png  (ref-aaaa)");
    assert!(lines[7].starts_with("  2. ") && lines[7].contains("x.png"));
    assert_eq!(lines[8], "Запрос:");
    assert_eq!(&lines[9..], ["строка 1", "строка 2"]);

    let v = inputs::inputs_json(&sample_inputs(), None);
    assert_eq!(v["userEntryId"], "ent_u");
    assert_eq!(v["references"][0]["ref"], "ref-aaaa");
    assert!(v["references"][0].get("file").is_none() && v["references"][0].get("sha256").is_none());
    assert!(v["references"][1]["field"].is_null());
}

#[tokio::test]
async fn status_inputs_runs_against_daemon() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/health")).respond_with(ResponseTemplate::new(200).set_body_json(health_body())).mount(&server).await;
    mount_jobs(&server, &[job_json("lj_A", "ent_a", Some("job_A"))]).await;
    mount_single_page(&server, vec![user_entry("ent_u", "q", json!([])), assistant_entry("ent_a", Some("ent_u"), "job_A")]).await;
    let dir = config_for(&server);
    for json in [false, true] {
        let ctx = Context { config_dir: dir.path().to_path_buf(), json };
        status::run(&ctx, status::Args { id: "job_A".into(), inputs: true }).await.unwrap();
    }
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: false };
    let err = status::run(&ctx, status::Args { id: "job_nope".into(), inputs: true }).await.unwrap_err();
    assert_unavailable(&err);
}

// ---------------------------------------------------------------- sanitizing

#[test]
fn sanitizes_file_names() {
    assert_eq!(inputs::sanitize_file_name("env_01.png"), "env_01.png");
    assert_eq!(inputs::sanitize_file_name("a<b>c:d\"e|f?g*h.png"), "a_b_c_d_e_f_g_h.png");
    assert_eq!(inputs::sanitize_file_name("C:\\Users\\me\\pic.png"), "pic.png");
    assert_eq!(inputs::sanitize_file_name("dir/sub/pic.png"), "pic.png");
    assert_eq!(inputs::sanitize_file_name("name. . "), "name");
    assert_eq!(inputs::sanitize_file_name("  .hidden "), "hidden");
    assert_eq!(inputs::sanitize_file_name(""), "file");
    assert_eq!(inputs::sanitize_file_name("..."), "file");
    assert_eq!(inputs::sanitize_file_name("tab\tname\n.png"), "tab_name_.png");
    // Capped by UTF-8 bytes (not chars), cut on a char boundary, extension kept.
    let long = format!("{}.png", "я".repeat(300));
    let s = inputs::sanitize_file_name(&long);
    assert!(s.len() <= 150 && s.ends_with(".png") && s.starts_with('я'), "{} bytes: {s}", s.len());
    let odd = format!("{}.jpeg", "😀".repeat(100));
    let s = inputs::sanitize_file_name(&odd);
    assert!(s.len() <= 150 && s.ends_with(".jpeg"), "{} bytes: {s}", s.len());
    let no_ext = "ж".repeat(200);
    assert!(inputs::sanitize_file_name(&no_ext).len() <= 150);
    let r = inputs::InputReference { n: 3, name: "a/b?.png".into(), field: None, r#ref: "r".into(), mime: "image/png".into() };
    assert_eq!(inputs::reference_file_name(&r), "03_b_.png");
}

// ---------------------------------------------------------------- export

#[tokio::test]
async fn export_writes_files_in_order_with_manifest() {
    let server = MockServer::start().await;
    let a: &[u8] = b"\x89PNG-first-image";
    let b: &[u8] = b"\x89PNG-second-image-longer";
    mount_asset(&server, "ref-aaaa", a).await;
    mount_asset(&server, "ref-bbbb", b).await;
    let mut ins = sample_inputs();
    ins.references[1].name = "we:ird?.png".into();
    let out = tempfile::tempdir().unwrap();
    let target = out.path().join("job");

    let exported = inputs::export(&client(&server), &ins, &target).await.unwrap();
    assert_eq!(std::fs::read_to_string(target.join("prompt.txt")).unwrap(), "строка 1\nстрока 2");
    let params: Value = serde_json::from_slice(&std::fs::read(target.join("params.json")).unwrap()).unwrap();
    assert_eq!(params, json!({ "aspect": "16:9" }));
    assert_eq!(std::fs::read(target.join("01_env_01.png")).unwrap(), a);
    assert_eq!(std::fs::read(target.join("02_we_ird_.png")).unwrap(), b);
    assert!(!std::fs::read_dir(&target).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".part")));

    let manifest: Value = serde_json::from_slice(&std::fs::read(target.join("inputs.json")).unwrap()).unwrap();
    assert_eq!(manifest, exported.manifest);
    assert_eq!(manifest["jobId"], "job_A");
    assert_eq!(manifest["localJobId"], "lj_A");
    assert_eq!(manifest["sessionId"], SESSION);
    assert_eq!(manifest["userEntryId"], "ent_u");
    assert_eq!(manifest["model"], "nano-banana-2");
    assert_eq!(manifest["createdAt"], "2026-10-28T10:00:00.000Z");
    assert_eq!(manifest["prompt"], "строка 1\nстрока 2");
    assert_eq!(manifest["params"], json!({ "aspect": "16:9" }));
    let refs = manifest["references"].as_array().unwrap();
    assert_eq!(refs.len(), 2);
    assert_eq!(refs[0]["n"], 1);
    assert_eq!(refs[0]["name"], "env_01.png");
    assert_eq!(refs[0]["field"], "reference_images");
    assert_eq!(refs[0]["ref"], "ref-aaaa");
    assert_eq!(refs[0]["mime"], "image/png");
    assert_eq!(refs[0]["file"], "01_env_01.png");
    assert_eq!(refs[0]["sha256"], sha(a));
    assert_eq!(refs[0]["bytes"], a.len());
    assert_eq!(refs[1]["file"], "02_we_ird_.png");
    assert_eq!(refs[1]["sha256"], sha(b));
    assert!(refs[1]["field"].is_null());

    // Reported files: prompt, params, two images, manifest last.
    let names: Vec<String> = exported.files.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
    assert_eq!(names, ["prompt.txt", "params.json", "01_env_01.png", "02_we_ird_.png", "inputs.json"]);

    // A repeated export with the same bytes is a no-op.
    inputs::export(&client(&server), &ins, &target).await.unwrap();
}

#[tokio::test]
async fn export_fails_on_different_existing_file() {
    let server = MockServer::start().await;
    mount_asset(&server, "ref-aaaa", b"new-bytes").await;
    mount_asset(&server, "ref-bbbb", b"other").await;
    let ins = sample_inputs();
    let out = tempfile::tempdir().unwrap();

    std::fs::write(out.path().join("01_env_01.png"), b"old-bytes").unwrap();
    let err = inputs::export(&client(&server), &ins, out.path()).await.unwrap_err();
    let msg = output::error_message(&err);
    assert!(msg.contains("уже существует") && msg.contains("01_env_01.png"), "{msg}");
    // The old file is untouched and no manifest was written.
    assert_eq!(std::fs::read(out.path().join("01_env_01.png")).unwrap(), b"old-bytes");
    assert!(!out.path().join("inputs.json").exists());

    // Same for a text file.
    let out2 = tempfile::tempdir().unwrap();
    std::fs::write(out2.path().join("prompt.txt"), "другой запрос").unwrap();
    let err = inputs::export(&client(&server), &ins, out2.path()).await.unwrap_err();
    assert!(output::error_message(&err).contains("prompt.txt"));
}

#[tokio::test]
async fn export_reports_missing_references_after_exporting_the_rest() {
    let server = MockServer::start().await;
    mount_asset(&server, "ref-aaaa", b"first").await;
    Mock::given(method("GET"))
        .and(path(format!("/api/sessions/{SESSION}/assets/ref-bbbb")))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({ "error": { "code": "asset_not_found", "message": "нет" } })))
        .mount(&server)
        .await;
    let out = tempfile::tempdir().unwrap();
    let err = inputs::export(&client(&server), &sample_inputs(), out.path()).await.unwrap_err();
    assert_ne!(err.exit_code(), 0);
    let msg = output::error_message(&err);
    assert!(msg.contains("x.png") && msg.contains("ref-bbbb") && !msg.contains("env_01.png"), "{msg}");
    assert_eq!(std::fs::read(out.path().join("01_env_01.png")).unwrap(), b"first");
    assert!(out.path().join("prompt.txt").exists() && out.path().join("params.json").exists());
    assert!(!out.path().join("inputs.json").exists());
    assert!(!out.path().join("02_x.png").exists());
}

#[tokio::test]
async fn download_inputs_works_for_failed_job_and_plain_download_is_unchanged() {
    let server = MockServer::start().await;
    Mock::given(method("GET")).and(path("/health")).respond_with(ResponseTemplate::new(200).set_body_json(health_body())).mount(&server).await;
    // The job failed (phase canceled, no results): the plain download refuses, --inputs must not.
    mount_jobs(&server, &[job_json("lj_A", "ent_a", Some("job_A"))]).await;
    mount_single_page(
        &server,
        vec![
            user_entry("ent_u", "запрос", json!([reference("env_01.png", "reference_images", "ref-aaaa")])),
            assistant_entry("ent_a", Some("ent_u"), "job_A"),
        ],
    )
    .await;
    mount_asset(&server, "ref-aaaa", b"png-bytes").await;
    let dir = config_for(&server);
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: false };
    let out = tempfile::tempdir().unwrap();

    download::run(&ctx, download::Args { id: "job_A".into(), out: Some(out.path().to_path_buf()), inputs: true }).await.unwrap();
    assert_eq!(std::fs::read(out.path().join("01_env_01.png")).unwrap(), b"png-bytes");
    assert!(out.path().join("inputs.json").exists());

    // Without --inputs the failed job is still an error, as before.
    let err = download::run(&ctx, download::Args { id: "job_A".into(), out: Some(out.path().to_path_buf()), inputs: false })
        .await
        .unwrap_err();
    assert_ne!(err.exit_code(), 0);
}

// ---------------------------------------------------------------- fallback: jobs the daemon no longer lists

fn session_info_json(id: &str) -> Value {
    json!({
        "id": id, "title": "t", "projectName": null, "defaults": { "model": null, "params": {} },
        "createdAt": "2026-10-28T10:00:00.000Z", "updatedAt": "2026-10-28T10:00:00.000Z", "entryCount": 0, "activeJobs": 0
    })
}

fn assistant_with_local(id: &str, user: &str, server: &str, local: &str) -> Value {
    let mut v = assistant_entry(id, Some(user), server);
    v["localJobId"] = json!(local);
    v
}

/// The daemon lists no jobs at all (as for jobs beyond its 500-job cap); the session feeds still know them.
async fn mount_unlisted(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/api/jobs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/jobs/lj_old"))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({ "error": { "code": "job_not_found", "message": "нет" } })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [session_info_json("chs_other"), session_info_json(SESSION)] })))
        .mount(server)
        .await;
    // The first session has nothing relevant (its feed answers 404 for a session deleted meanwhile).
    Mock::given(method("GET"))
        .and(path("/api/sessions/chs_other/events"))
        .respond_with(ResponseTemplate::new(404).set_body_json(json!({ "error": { "code": "session_not_found", "message": "нет" } })))
        .mount(server)
        .await;
    mount_single_page(
        server,
        vec![
            user_entry("ent_u0", "не тот", json!([])),
            assistant_with_local("ent_a0", "ent_u0", "job_other", "lj_other"),
            user_entry("ent_u", "старый запрос", json!([reference("old.png", "reference_images", "ref-oldd")])),
            assistant_with_local("ent_a", "ent_u", "job_old", "lj_old"),
        ],
    )
    .await;
}

#[tokio::test]
async fn resolves_jobs_missing_from_daemon_list_through_session_events() {
    let server = MockServer::start().await;
    mount_unlisted(&server).await;
    let c = client(&server);
    for id in ["job_old", "lj_old"] {
        let (job, found) = inputs::resolve(&c, id).await.unwrap();
        assert!(job.is_none(), "{id}");
        assert_eq!(found.prompt, "старый запрос");
        assert_eq!(found.session_id, SESSION);
        assert_eq!(found.user_entry_id, "ent_u");
        assert_eq!(found.job_id.as_deref(), Some("job_old"));
        assert_eq!(found.local_job_id, "lj_old");
        assert_eq!(found.model, "nano-banana-2");
        assert_eq!(found.created_at, "2023-11-14T22:13:21.000Z");
        assert_eq!(found.references.len(), 1);
        assert_eq!(found.references[0].r#ref, "ref-oldd");
    }
    // An id nobody knows is still "unavailable".
    assert_unavailable(&inputs::resolve(&c, "job_nowhere").await.unwrap_err());
    assert_unavailable(&inputs::resolve(&c, "lj_nowhere").await.unwrap_err());
}

#[tokio::test]
async fn session_job_index_maps_server_to_local_ids() {
    let server = MockServer::start().await;
    mount_unlisted(&server).await;
    let index = inputs::session_job_index(&client(&server)).await.unwrap();
    assert_eq!(index.len(), 2);
    assert_eq!(index.get("job_old").map(String::as_str), Some("lj_old"));
    assert_eq!(index.get("job_other").map(String::as_str), Some("lj_other"));
}
