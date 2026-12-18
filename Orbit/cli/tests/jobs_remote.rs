// `argolink jobs --remote`: clap parsing, date validation and from/to computation, pagination with client-side
// filters, the local-inputs marker and the JSON shape. The daemon is mocked with wiremock like in commands.rs.
use std::sync::{Arc, Mutex};

use argolink::commands::jobs::{
    self, Args, DEFAULT_REMOTE_LIMIT, DEFAULT_SINCE, RemoteFilter, USAGE_PAGE_SIZE, collect_remote, date_range, fetch_local_index,
    inputs_text, mark_rows, parse_date, prompt_preview, render_remote, validate,
};
use argolink::commands::{Cli, Command, Context};
use argolink::config::Config;
use argolink::error::{CliError, exit};
use argolink::wire::{UsageItem, UsageListResponse, UsageQuery};
use chrono::{DateTime, Utc};
use clap::Parser;
use clap::error::ErrorKind;
use serde_json::{Value, json};
use wiremock::matchers::{method, path, query_param, query_param_is_missing};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn parse(args: &[&str]) -> Args {
    let mut v = vec!["argolink", "jobs"];
    v.extend_from_slice(args);
    match Cli::try_parse_from(v).unwrap_or_else(|e| panic!("parse {args:?}: {e}")).command {
        Command::Jobs(a) => a,
        other => panic!("expected jobs, got {other:?}"),
    }
}

fn parse_err(args: &[&str]) -> clap::Error {
    let mut v = vec!["argolink", "jobs"];
    v.extend_from_slice(args);
    Cli::try_parse_from(v).expect_err("must not parse")
}

fn now() -> DateTime<Utc> {
    "2026-11-08T12:30:45.123Z".parse().unwrap()
}

fn usage_msg(e: &CliError) -> String {
    match e {
        CliError::Usage(m) => m.clone(),
        other => panic!("expected usage error, got {other:?}"),
    }
}

fn remote_args() -> Args {
    Args { remote: true, ..Default::default() }
}

// ---------------------------------------------------------------- clap parsing

#[test]
fn plain_jobs_keeps_local_behaviour() {
    let a = parse(&[]);
    assert!(!a.active && !a.remote && !a.all);
    assert!(a.since.is_none() && a.until.is_none() && a.model.is_none() && a.grep.is_none() && a.limit.is_none());
    let a = parse(&["--active"]);
    assert!(a.active && !a.remote);
}

#[test]
fn parses_all_remote_flags() {
    let a = parse(&[
        "--remote", "--since", "2026-01-01", "--until", "2026-02-01", "--model", "nano-banana-2", "--grep", "кот", "--limit", "5",
    ]);
    assert!(a.remote && !a.all && !a.active);
    assert_eq!(a.since.as_deref(), Some("2026-01-01"));
    assert_eq!(a.until.as_deref(), Some("2026-02-01"));
    assert_eq!(a.model.as_deref(), Some("nano-banana-2"));
    assert_eq!(a.grep.as_deref(), Some("кот"));
    assert_eq!(a.limit, Some(5));
    assert!(validate(&a).is_ok());

    let a = parse(&["--remote", "--all"]);
    assert!(a.remote && a.all && a.limit.is_none());
    assert!(validate(&a).is_ok());
}

#[test]
fn remote_only_flags_require_remote() {
    for flags in [
        &["--since", "2026-01-01"][..],
        &["--until", "2026-01-01"],
        &["--model", "m"],
        &["--grep", "x"],
        &["--limit", "3"],
        &["--all"],
    ] {
        assert_eq!(parse_err(flags).kind(), ErrorKind::MissingRequiredArgument, "{flags:?}");
    }
}

#[test]
fn rejects_remote_with_active_and_limit_with_all() {
    assert_eq!(parse_err(&["--remote", "--active"]).kind(), ErrorKind::ArgumentConflict);
    assert_eq!(parse_err(&["--active", "--remote"]).kind(), ErrorKind::ArgumentConflict);
    assert_eq!(parse_err(&["--remote", "--limit", "5", "--all"]).kind(), ErrorKind::ArgumentConflict);
    assert_eq!(parse_err(&["--remote", "--limit", "0"]).kind(), ErrorKind::ValueValidation);
    assert_eq!(parse_err(&["--remote", "--limit", "many"]).kind(), ErrorKind::ValueValidation);
}

#[test]
fn validate_rejects_bad_programmatic_args() {
    // Same rules as clap, for Args built in code.
    let e = validate(&Args { grep: Some("x".into()), ..Default::default() }).unwrap_err();
    assert!(usage_msg(&e).contains("--grep") && usage_msg(&e).contains("--remote"));
    assert_eq!(e.exit_code(), exit::USAGE);
    assert!(usage_msg(&validate(&Args { all: true, ..Default::default() }).unwrap_err()).contains("--all"));
    assert!(usage_msg(&validate(&Args { remote: true, active: true, ..Default::default() }).unwrap_err()).contains("--active"));
    assert!(validate(&Args { remote: true, all: true, limit: Some(3), ..Default::default() }).is_err());
    assert!(validate(&Args { remote: true, limit: Some(0), ..Default::default() }).is_err());
    assert!(validate(&Args { active: true, ..Default::default() }).is_ok());
    assert!(validate(&remote_args()).is_ok());
}

// ---------------------------------------------------------------- dates

#[test]
fn parse_date_accepts_only_real_calendar_days() {
    assert_eq!(parse_date("--since", "2026-10-31").unwrap().to_string(), "2026-10-31");
    assert!(parse_date("--since", "2024-02-29").is_ok());
    for bad in ["2026-02-30", "2026-13-01", "2026-00-10", "2025-02-29", "2026-1-5", "20261001", "abc", "", "2026-10-01T00:00", "2026/10/01"] {
        let e = parse_date("--since", bad).unwrap_err();
        let msg = usage_msg(&e);
        assert!(msg.contains("--since") && msg.contains("Некорректная дата"), "{bad}: {msg}");
        assert_eq!(e.exit_code(), exit::USAGE);
    }
    assert!(usage_msg(&parse_date("--until", "2026-02-30").unwrap_err()).contains("--until"));
}

#[test]
fn date_range_defaults_are_explicit_and_not_the_current_month() {
    let (from, to) = date_range(None, None, now()).unwrap();
    assert_eq!(from, DEFAULT_SINCE);
    assert_eq!(from, "2000-01-01T00:00:00Z");
    assert_eq!(to, "2026-11-08T12:30:45.123Z");
}

#[test]
fn date_range_until_is_inclusive() {
    assert_eq!(date_range(None, Some("2026-10-31"), now()).unwrap().1, "2026-11-01T00:00:00Z");
    assert_eq!(date_range(None, Some("2024-02-29"), now()).unwrap().1, "2024-03-01T00:00:00Z");
    assert_eq!(date_range(None, Some("2025-12-31"), now()).unwrap().1, "2026-01-01T00:00:00Z");
    let (from, to) = date_range(Some("2026-10-01"), Some("2026-10-01"), now()).unwrap();
    assert_eq!((from.as_str(), to.as_str()), ("2026-10-01T00:00:00Z", "2026-10-02T00:00:00Z"));
}

#[test]
fn date_range_since_only() {
    let (from, to) = date_range(Some("2026-10-01"), None, now()).unwrap();
    assert_eq!(from, "2026-10-01T00:00:00Z");
    assert_eq!(to, "2026-11-08T12:30:45.123Z");
}

#[test]
fn date_range_rejects_inverted_and_invalid_periods() {
    let e = date_range(Some("2026-10-05"), Some("2026-10-04"), now()).unwrap_err();
    assert!(usage_msg(&e).contains("--since") && usage_msg(&e).contains("--until"));
    assert_eq!(e.exit_code(), exit::USAGE);
    // The start in the future, the end before the default start.
    assert!(date_range(Some("2027-01-01"), None, now()).is_err());
    assert!(date_range(None, Some("1999-12-31"), now()).is_err());
    // Calendar errors win and name the flag.
    assert!(usage_msg(&date_range(Some("2026-02-30"), None, now()).unwrap_err()).contains("--since"));
    assert!(usage_msg(&date_range(None, Some("nope"), now()).unwrap_err()).contains("--until"));
}

// ---------------------------------------------------------------- filters / presentation

fn item(job_id: &str, model: &str, prompt: Option<&str>) -> UsageItem {
    serde_json::from_value(json!({
        "jobId": job_id, "userId": "usr_1", "companyId": "cmp_1", "model": model, "kind": "image", "state": "succeeded",
        "prompt": prompt, "createdAt": "2026-10-28T10:00:00.000Z", "finishedAt": "2026-10-28T10:00:20.000Z",
        "estimate": "0.040000", "hold": null, "cost": "0.039000"
    }))
    .expect("UsageItem")
}

#[test]
fn model_filter_is_exact_and_case_insensitive() {
    let f = RemoteFilter::new(Some("Nano-Banana-2"), None);
    assert!(f.matches(&item("job_1", "nano-banana-2", Some("x"))));
    assert!(f.matches(&item("job_2", "NANO-BANANA-2", None)));
    assert!(!f.matches(&item("job_3", "nano-banana-2-pro", Some("x"))));
    assert!(!f.matches(&item("job_4", "nano-banana", Some("x"))));
}

#[test]
fn grep_filter_is_case_insensitive_substring_of_prompt() {
    let f = RemoteFilter::new(None, Some("КОТ"));
    assert!(f.matches(&item("job_1", "m", Some("Рыжий кот в космосе"))));
    assert!(f.matches(&item("job_2", "m", Some("КОТлета"))));
    assert!(!f.matches(&item("job_3", "m", Some("собака"))));
    // No prompt never matches a grep, but passes without one.
    assert!(!f.matches(&item("job_4", "m", None)));
    assert!(RemoteFilter::new(None, None).matches(&item("job_4", "m", None)));
}

#[test]
fn model_and_grep_combine_with_and() {
    let f = RemoteFilter::new(Some("m1"), Some("cat"));
    assert!(f.matches(&item("job_1", "m1", Some("A Cat"))));
    assert!(!f.matches(&item("job_2", "m2", Some("A Cat"))));
    assert!(!f.matches(&item("job_3", "m1", Some("A dog"))));
}

#[test]
fn prompt_preview_is_single_line_and_cut() {
    assert_eq!(prompt_preview(None), "");
    assert_eq!(prompt_preview(Some("  a\n b\r\n\tc  ")), "a b c");
    let long = "я".repeat(100);
    let cut = prompt_preview(Some(&long));
    assert_eq!(cut.chars().count(), 60);
    assert!(cut.ends_with('…'));
    assert_eq!(prompt_preview(Some(&"x".repeat(60))).chars().count(), 60);
}

#[test]
fn inputs_marker_texts() {
    assert_eq!(inputs_text(Some(true)), "есть");
    assert_eq!(inputs_text(Some(false)), "—");
    assert_eq!(inputs_text(None), "?");
}

#[test]
fn mark_rows_matches_server_job_id_to_local_job() {
    let items = vec![item("job_a", "m", Some("p")), item("job_b", "m", Some("q"))];
    let local = [("job_a".to_string(), "lj_1".to_string())].into_iter().collect();
    let rows = mark_rows(items.clone(), Some(&local));
    assert_eq!((rows[0].local_job_id.as_deref(), rows[0].inputs_local), (Some("lj_1"), Some(true)));
    assert_eq!((rows[1].local_job_id.as_deref(), rows[1].inputs_local), (None, Some(false)));
    // Daemon not running: unknown.
    let rows = mark_rows(items, None);
    assert!(rows.iter().all(|r| r.local_job_id.is_none() && r.inputs_local.is_none()));
}

#[test]
fn render_remote_table_columns_and_hint() {
    let local = [("job_a".to_string(), "lj_1".to_string())].into_iter().collect();
    let rows = mark_rows(vec![item("job_a", "nano-banana-2", Some("кот\nв космосе")), item("job_b", "m", None)], Some(&local));
    let text = render_remote(&rows, false);
    let header = text.lines().next().unwrap();
    for h in ["ЗАДАЧА", "СОЗДАНА", "МОДЕЛЬ", "СОСТОЯНИЕ", "СТОИМОСТЬ", "ВХОДЫ", "ЗАПРОС"] {
        assert!(header.contains(h), "{h} in {header}");
    }
    let first = text.lines().nth(1).unwrap();
    assert!(first.contains("job_a") && first.contains("есть") && first.contains("кот в космосе") && first.contains("готово"), "{first}");
    let second = text.lines().nth(2).unwrap();
    assert!(second.contains("job_b") && second.contains("—"), "{second}");
    assert!(!text.contains("Показаны первые"));

    let text = render_remote(&rows, true);
    assert!(text.ends_with("Показаны первые 2; добавьте --all или --limit."), "{text}");
    // Unknown marker.
    let rows = mark_rows(vec![item("job_a", "m", Some("p"))], None);
    assert!(render_remote(&rows, false).lines().nth(1).unwrap().contains('?'));
}

// ---------------------------------------------------------------- pagination (pure, scripted pages)

type Pages = Vec<(Vec<UsageItem>, Option<&'static str>)>;
type Seen = Arc<Mutex<Vec<UsageQuery>>>;

/// Scripted server: request `i` answers with `pages[i]`; every query is recorded.
fn scripted(
    pages: Pages,
) -> (Seen, impl FnMut(UsageQuery) -> std::future::Ready<Result<UsageListResponse, CliError>>) {
    let seen: Seen = Arc::default();
    let log = seen.clone();
    let fetch = move |q: UsageQuery| {
        let mut log = log.lock().unwrap();
        let i = log.len();
        log.push(q);
        let (items, next) = pages.get(i).cloned().unwrap_or_else(|| panic!("unexpected request #{}", i + 1));
        std::future::ready(Ok(UsageListResponse { items, next_cursor: next.map(String::from), ..Default::default() }))
    };
    (seen, fetch)
}

fn ids(items: &[UsageItem]) -> Vec<&str> {
    items.iter().map(|i| i.job_id.as_str()).collect()
}

const FROM: &str = "2026-10-01T00:00:00Z";
const TO: &str = "2026-11-01T00:00:00Z";

fn three_pages() -> Pages {
    vec![
        (vec![item("job_1", "other", Some("a")), item("job_2", "other", Some("b"))], Some("c1")),
        (vec![item("job_3", "want", Some("x")), item("job_4", "want", Some("y")), item("job_5", "other", None)], Some("c2")),
        (vec![item("job_6", "want", Some("z"))], None),
    ]
}

#[tokio::test]
async fn pages_until_cursor_ends_skipping_non_matching_pages() {
    let (seen, fetch) = scripted(three_pages());
    let filter = RemoteFilter::new(Some("want"), None);
    let got = collect_remote(fetch, FROM, TO, &filter, None).await.unwrap();
    assert_eq!(ids(&got.items), ["job_3", "job_4", "job_6"]);
    assert!(!got.truncated);
    let seen = seen.lock().unwrap();
    let cursors: Vec<_> = seen.iter().map(|q| q.cursor.as_deref()).collect();
    assert_eq!(cursors, [None, Some("c1"), Some("c2")]);
    for q in seen.iter() {
        assert_eq!((q.from.as_deref(), q.to.as_deref(), q.limit, q.month.as_deref()), (Some(FROM), Some(TO), Some(USAGE_PAGE_SIZE), None));
    }
    assert_eq!(USAGE_PAGE_SIZE, 100);
}

#[tokio::test]
async fn keeps_paging_over_pages_without_matches() {
    let pages = vec![
        (vec![item("job_1", "other", None)], Some("c1")),
        (vec![item("job_2", "other", None)], Some("c2")),
        (vec![item("job_3", "want", Some("x"))], None),
    ];
    let (seen, fetch) = scripted(pages);
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::new(Some("want"), None), Some(1)).await.unwrap();
    assert_eq!(ids(&got.items), ["job_3"]);
    assert!(!got.truncated, "the last page has no cursor and no further match");
    assert_eq!(seen.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn limit_stops_traversal_and_marks_truncated() {
    // Limit reached on a page that still has a cursor: the next page is not requested.
    let (seen, fetch) = scripted(three_pages());
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::new(Some("want"), None), Some(2)).await.unwrap();
    assert_eq!(ids(&got.items), ["job_3", "job_4"]);
    assert!(got.truncated);
    assert_eq!(seen.lock().unwrap().len(), 2);

    // Limit reached in the middle of a page.
    let (seen, fetch) = scripted(three_pages());
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::new(Some("want"), None), Some(1)).await.unwrap();
    assert_eq!(ids(&got.items), ["job_3"]);
    assert!(got.truncated);
    assert_eq!(seen.lock().unwrap().len(), 2);

    // Limit equals the number of matches and the last page has no cursor: nothing is cut.
    let (_, fetch) = scripted(three_pages());
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::new(Some("want"), None), Some(3)).await.unwrap();
    assert_eq!(got.items.len(), 3);
    assert!(!got.truncated);
}

#[tokio::test]
async fn default_limit_is_one_hundred_and_all_means_none() {
    assert_eq!(DEFAULT_REMOTE_LIMIT, 100);
    let page = |start: usize, next: Option<&'static str>| {
        ((start..start + 100).map(|i| item(&format!("job_{i}"), "m", Some("p"))).collect::<Vec<_>>(), next)
    };
    let pages = vec![page(0, Some("c1")), page(100, Some("c2")), page(200, None)];

    let (seen, fetch) = scripted(pages.clone());
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::default(), Some(DEFAULT_REMOTE_LIMIT)).await.unwrap();
    assert_eq!(got.items.len(), 100);
    assert!(got.truncated);
    assert_eq!(seen.lock().unwrap().len(), 1);

    let (_, fetch) = scripted(pages);
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::default(), None).await.unwrap();
    assert_eq!(got.items.len(), 300);
    assert!(!got.truncated);
}

#[tokio::test]
async fn grep_filters_while_paging() {
    let pages = vec![
        (vec![item("job_1", "m", Some("Рыжий КОТ")), item("job_2", "m", Some("пёс"))], Some("c1")),
        (vec![item("job_3", "m", None), item("job_4", "m", Some("чёрный кот"))], None),
    ];
    let (_, fetch) = scripted(pages);
    let got = collect_remote(fetch, FROM, TO, &RemoteFilter::new(None, Some("кот")), None).await.unwrap();
    assert_eq!(ids(&got.items), ["job_1", "job_4"]);
}

#[tokio::test]
async fn repeated_cursor_is_an_error_not_an_endless_loop() {
    let pages = vec![
        (vec![item("job_1", "m", None)], Some("same")),
        (vec![item("job_2", "m", None)], Some("same")),
        (vec![item("job_3", "m", None)], Some("same")),
    ];
    let (seen, fetch) = scripted(pages);
    let e = collect_remote(fetch, FROM, TO, &RemoteFilter::default(), None).await.unwrap_err();
    assert!(matches!(e, CliError::Other(_)), "{e:?}");
    assert_eq!(seen.lock().unwrap().len(), 2, "stops as soon as the cursor repeats");
}

#[tokio::test]
async fn fetch_errors_propagate() {
    let fetch = |_q: UsageQuery| std::future::ready(Err::<UsageListResponse, _>(CliError::DaemonNotRunning));
    let e = collect_remote(fetch, FROM, TO, &RemoteFilter::default(), None).await.unwrap_err();
    assert!(matches!(e, CliError::DaemonNotRunning));
}

// ---------------------------------------------------------------- over HTTP with a mocked daemon

/// A config dir whose daemon port is the mock server's.
fn dir_for(server: &MockServer) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let mut cfg = Config::load_or_create(dir.path()).unwrap();
    cfg.port = server.address().port();
    cfg.save(dir.path()).unwrap();
    dir
}

fn unused_port_dir() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut cfg = Config::load_or_create(dir.path()).unwrap();
    cfg.port = port;
    cfg.save(dir.path()).unwrap();
    dir
}

fn usage_json(items: &[UsageItem], next: Option<&str>) -> Value {
    json!({ "items": items, "nextCursor": next, "totals": { "count": items.len(), "cost": "0.000000", "held": "0.000000" } })
}

fn local_job_json(id: &str, server_job_id: Option<&str>) -> Value {
    json!({
        "id": id, "sessionId": "chs_1", "entryId": "ent_1", "serverJobId": server_job_id, "model": "m", "kind": "image",
        "phase": "finished", "serverState": "succeeded", "active": false, "progress": 100, "etaSeconds": null,
        "estimate": "0.040000", "cost": "0.039000",
        "download": { "state": "done", "done": 0, "total": 0, "attempts": 0, "error": null },
        "error": null, "createdAt": "2026-10-28T10:00:00.000Z", "updatedAt": "2026-10-28T10:00:05.000Z"
    })
}

/// Mounts /api/usage (two pages by cursor) and /api/jobs on the mock daemon.
async fn mount_daemon(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/api/usage"))
        .and(query_param_is_missing("cursor"))
        .respond_with(ResponseTemplate::new(200).set_body_json(usage_json(
            &[item("job_new", "m1", Some("Рыжий кот")), item("job_skip", "m2", Some("кот"))],
            Some("page2"),
        )))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/usage"))
        .and(query_param("cursor", "page2"))
        .respond_with(ResponseTemplate::new(200).set_body_json(usage_json(&[item("job_old", "m1", Some("старый КОТ"))], None)))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/jobs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "items": [local_job_json("lj_1", Some("job_old")), local_job_json("lj_2", None), local_job_json("lj_3", Some("job_other"))]
        })))
        .mount(server)
        .await;
}

#[tokio::test]
async fn fetch_local_index_maps_server_ids_or_is_none_without_daemon() {
    let server = MockServer::start().await;
    mount_daemon(&server).await;
    let dir = dir_for(&server);
    let index = fetch_local_index(dir.path()).await.expect("daemon answers");
    assert_eq!(index.len(), 2);
    assert_eq!(index.get("job_old").map(String::as_str), Some("lj_1"));
    assert_eq!(index.get("job_other").map(String::as_str), Some("lj_3"));

    assert!(fetch_local_index(unused_port_dir().path()).await.is_none());
}

#[tokio::test]
async fn remote_listing_over_daemon_marks_local_inputs_and_has_json_shape() {
    use argolink::commands::daemon_client::fetch_usage;
    let server = MockServer::start().await;
    mount_daemon(&server).await;
    let dir = dir_for(&server);
    let d = dir.path();

    let (from, to) = date_range(Some("2026-10-01"), Some("2026-10-31"), now()).unwrap();
    let filter = RemoteFilter::new(Some("m1"), Some("кот"));
    let got = collect_remote(|q| async move { fetch_usage(d, &q).await }, &from, &to, &filter, Some(DEFAULT_REMOTE_LIMIT)).await.unwrap();
    assert_eq!(ids(&got.items), ["job_new", "job_old"]);

    let local = fetch_local_index(d).await;
    let rows = mark_rows(got.items, local.as_ref());
    let v = serde_json::to_value(jobs::RemoteList { items: rows, truncated: got.truncated }).unwrap();
    assert_eq!(v["truncated"], json!(false));
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    // UsageItem fields stay in wire form next to the marker.
    assert_eq!(items[0]["jobId"], "job_new");
    assert_eq!(items[0]["model"], "m1");
    assert_eq!(items[0]["state"], "succeeded");
    assert_eq!(items[0]["cost"], "0.039000");
    assert_eq!(items[0]["localJobId"], Value::Null);
    assert_eq!(items[0]["inputsLocal"], json!(false));
    assert_eq!(items[1]["jobId"], "job_old");
    assert_eq!(items[1]["localJobId"], "lj_1");
    assert_eq!(items[1]["inputsLocal"], json!(true));

    // Without a daemon the marker is unknown: both keys are present and null.
    let rows = mark_rows(vec![item("job_x", "m1", None)], None);
    let v = serde_json::to_value(jobs::RemoteList { items: rows, truncated: true }).unwrap();
    assert_eq!(v["truncated"], json!(true));
    assert!(v["items"][0].as_object().unwrap().contains_key("localJobId"));
    assert_eq!(v["items"][0]["localJobId"], Value::Null);
    assert_eq!(v["items"][0]["inputsLocal"], Value::Null);

    // The requests carried explicit from/to and the page size; pages followed the cursor.
    let reqs = server.received_requests().await.unwrap();
    let usage: Vec<_> = reqs.iter().filter(|r| r.url.path() == "/api/usage").collect();
    assert_eq!(usage.len(), 2);
    let param = |r: &wiremock::Request, k: &str| r.url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
    for r in &usage {
        assert_eq!(param(r, "from").as_deref(), Some("2026-10-01T00:00:00Z"));
        assert_eq!(param(r, "to").as_deref(), Some("2026-11-01T00:00:00Z"));
        assert_eq!(param(r, "limit").as_deref(), Some("100"));
        assert_eq!(param(r, "month"), None);
    }
    assert_eq!(param(usage[0], "cursor"), None);
    assert_eq!(param(usage[1], "cursor").as_deref(), Some("page2"));
}

#[tokio::test]
async fn run_remote_end_to_end_with_mock_daemon() {
    let server = MockServer::start().await;
    mount_daemon(&server).await;
    let dir = dir_for(&server);
    for json in [true, false] {
        let ctx = Context { config_dir: dir.path().to_path_buf(), json };
        let args = Args { remote: true, model: Some("M1".into()), grep: Some("кот".into()), limit: Some(10), ..Default::default() };
        jobs::run(&ctx, args).await.unwrap();
    }
    let reqs = server.received_requests().await.unwrap();
    // Default `until` is "now", `since` the fixed 2000-01-01; two pages and one local list per run.
    let first = reqs.iter().find(|r| r.url.path() == "/api/usage").unwrap();
    let from = first.url.query_pairs().find(|(n, _)| n == "from").map(|(_, v)| v.into_owned());
    assert_eq!(from.as_deref(), Some(DEFAULT_SINCE));
    assert_eq!(reqs.iter().filter(|r| r.url.path() == "/api/usage").count(), 4);
    assert_eq!(reqs.iter().filter(|r| r.url.path() == "/api/jobs").count(), 2);
}

#[tokio::test]
async fn run_rejects_bad_flags_before_any_network() {
    let dir = unused_port_dir();
    let ctx = Context { config_dir: dir.path().to_path_buf(), json: true };
    // Usage errors (exit 2), not "daemon not running" (exit 4).
    let e = jobs::run(&ctx, Args { since: Some("2026-01-01".into()), ..Default::default() }).await.unwrap_err();
    assert_eq!(e.exit_code(), exit::USAGE);
    let e = jobs::run(&ctx, Args { remote: true, active: true, ..Default::default() }).await.unwrap_err();
    assert_eq!(e.exit_code(), exit::USAGE);
    let e = jobs::run(&ctx, Args { remote: true, since: Some("2026-02-30".into()), ..Default::default() }).await.unwrap_err();
    assert_eq!(e.exit_code(), exit::USAGE);
    let e = jobs::run(&ctx, Args { remote: true, since: Some("2026-05-02".into()), until: Some("2026-05-01".into()), ..Default::default() })
        .await
        .unwrap_err();
    assert_eq!(e.exit_code(), exit::USAGE);
    // Plain `jobs` still needs the daemon.
    let e = jobs::run(&ctx, Args::default()).await.unwrap_err();
    assert_eq!(e.exit_code(), 4);
}

// ---------------------------------------------------------------- jobs beyond the daemon's 500-job list

fn session_events_json(entries: Vec<Value>) -> Value {
    json!({
        "sessionId": "chs_1",
        "session": {
            "id": "chs_1", "title": "t", "projectName": null, "defaults": { "model": null, "params": {} },
            "createdAt": "2026-10-28T10:00:00.000Z", "updatedAt": "2026-10-28T10:00:00.000Z", "entryCount": 0, "activeJobs": 0
        },
        "entries": entries, "cursor": "c1", "hasMore": false, "reset": false
    })
}

/// Mounts /api/jobs with `listed` jobs plus one session whose feed knows `job_old` -> `lj_old`.
async fn mount_listed_jobs_and_sessions(server: &MockServer, listed: usize) {
    let items: Vec<Value> = (0..listed).map(|i| local_job_json(&format!("lj_{i}"), Some(&format!("job_{i}")))).collect();
    Mock::given(method("GET"))
        .and(path("/api/jobs"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": items })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({ "items": [{
            "id": "chs_1", "title": "t", "projectName": null, "defaults": { "model": null, "params": {} },
            "createdAt": "2026-10-28T10:00:00.000Z", "updatedAt": "2026-10-28T10:00:00.000Z", "entryCount": 0, "activeJobs": 0
        }] })))
        .mount(server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/sessions/chs_1/events"))
        .respond_with(ResponseTemplate::new(200).set_body_json(session_events_json(vec![
            json!({ "id": "ent_a", "seq": 2, "role": "assistant", "ts": 1_700_000_001_000i64, "text": "",
                    "jobId": "job_old", "localJobId": "lj_old", "userEntryId": "ent_u" }),
            json!({ "id": "ent_u", "seq": 1, "role": "user", "ts": 1_700_000_000_000i64, "text": "q" }),
        ])))
        .mount(server)
        .await;
}

#[tokio::test]
async fn local_index_adds_session_events_when_daemon_list_is_full() {
    let server = MockServer::start().await;
    mount_listed_jobs_and_sessions(&server, jobs::DAEMON_JOBS_LIMIT).await;
    let dir = dir_for(&server);
    let index = fetch_local_index(dir.path()).await.expect("daemon answers");
    assert_eq!(index.len(), jobs::DAEMON_JOBS_LIMIT + 1);
    assert_eq!(index.get("job_old").map(String::as_str), Some("lj_old"));
    assert_eq!(index.get("job_7").map(String::as_str), Some("lj_7"));
}

#[tokio::test]
async fn local_index_skips_session_scan_when_daemon_list_is_not_full() {
    let server = MockServer::start().await;
    mount_listed_jobs_and_sessions(&server, 3).await;
    let dir = dir_for(&server);
    let index = fetch_local_index(dir.path()).await.expect("daemon answers");
    assert_eq!(index.len(), 3);
    assert!(index.get("job_old").is_none());
    let reqs = server.received_requests().await.unwrap();
    assert!(reqs.iter().all(|r| !r.url.path().starts_with("/api/sessions")));
}
