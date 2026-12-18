// Store: migrations, sessions, send, event feed (cursor paging, reset, duplicates), job -> entry
// derivation, crash recovery.
use argolink::error::{ApiError, ErrorCode};
use argolink::store::{
    AssetProgress, AssetState, DEFAULT_TITLE, EntryPatch, JobRuntime, MIGRATIONS, SCHEMA_VERSION, Store,
};
use argolink::wire::{
    DownloadState, Entry, EntryRole, EntryStatus, JobError, JobKind, JobState, LocalJob, LocalPhase, SendRequest,
    SessionCreateRequest, SessionDefaults, SessionUpdateRequest,
};
use serde_json::json;

fn open(dir: &tempfile::TempDir) -> Store {
    Store::open(&dir.path().join("daemon.db")).unwrap()
}

fn send_req(prompt: &str) -> SendRequest {
    SendRequest { prompt: prompt.into(), model: "m1".into(), ..Default::default() }
}

fn new_session(store: &Store) -> String {
    store.create_session(&SessionCreateRequest::default()).unwrap().id
}

fn is_api_code(e: &anyhow::Error, code: ErrorCode) -> bool {
    e.downcast_ref::<ApiError>().map(|a| a.code == code).unwrap_or(false)
}

fn user_entry(id: &str, text: &str) -> Entry {
    Entry { id: id.into(), role: EntryRole::User, ts: 1_700_000_000_000, text: text.into(), ..Default::default() }
}

#[test]
fn open_creates_wal_database_at_latest_version() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested").join("daemon.db");
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
    assert_eq!(SCHEMA_VERSION, MIGRATIONS.len() as i64);
    let epoch = store.epoch().unwrap();
    assert_eq!(epoch.len(), 16);
    drop(store);

    let raw = rusqlite::Connection::open(&path).unwrap();
    let mode: String = raw.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
    assert_eq!(mode, "wal");
}

#[test]
fn reopen_keeps_data_and_epoch() {
    let dir = tempfile::tempdir().unwrap();
    let (sid, epoch) = {
        let store = open(&dir);
        let s = store
            .create_session(&SessionCreateRequest { title: Some("Чат".into()), ..Default::default() })
            .unwrap();
        (s.id, store.epoch().unwrap())
    };
    let store = open(&dir);
    assert_eq!(store.epoch().unwrap(), epoch);
    assert_eq!(store.get_session(&sid).unwrap().unwrap().title, "Чат");
    assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
}

#[test]
fn migrates_an_older_database_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("daemon.db");
    {
        // A database as an older build left it: only migration 1 applied.
        let raw = rusqlite::Connection::open(&path).unwrap();
        raw.execute_batch(MIGRATIONS[0]).unwrap();
        raw.execute_batch("PRAGMA user_version = 1").unwrap();
        raw.execute(
            "INSERT INTO sessions (id, title, project_name, defaults_json, created_at, updated_at)
             VALUES ('chs_OLD', 'Старый', NULL, '{\"model\":null,\"params\":{}}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .unwrap();
    }
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
    assert_eq!(store.get_session("chs_OLD").unwrap().unwrap().title, "Старый");
    // Columns from migration 2 are usable.
    store.due_jobs(0).unwrap();
}

#[test]
fn database_from_a_newer_build_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("daemon.db");
    {
        let raw = rusqlite::Connection::open(&path).unwrap();
        raw.execute_batch(&format!("PRAGMA user_version = {}", SCHEMA_VERSION + 5)).unwrap();
    }
    assert!(Store::open(&path).is_err());
}

#[test]
fn session_crud_and_tombstone() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let created = store
        .create_session(&SessionCreateRequest {
            title: Some("A".into()),
            project_name: Some(Some("Проект".into())),
            defaults: Some(SessionDefaults { model: Some("m1".into()), params: json!({"n": 2}).as_object().unwrap().clone() }),
        })
        .unwrap();
    assert!(created.id.starts_with("chs_"));
    assert_eq!(created.project_name.as_deref(), Some("Проект"));
    assert_eq!(created.defaults.model.as_deref(), Some("m1"));
    assert_eq!((created.entry_count, created.active_jobs), (0, 0));

    let bare = store.create_session(&SessionCreateRequest::default()).unwrap();
    assert_eq!(bare.title, DEFAULT_TITLE);
    assert_eq!(bare.project_name, None);
    assert_eq!(bare.defaults.model, None);

    // PATCH: project cleared with Some(None), title kept.
    let updated = store
        .update_session(&created.id, &SessionUpdateRequest { project_name: Some(None), ..Default::default() })
        .unwrap()
        .unwrap();
    assert_eq!(updated.project_name, None);
    assert_eq!(updated.title, "A");
    assert_eq!(updated.defaults.model.as_deref(), Some("m1"));
    assert!(store.update_session("chs_NOPE", &SessionUpdateRequest::default()).unwrap().is_none());

    assert_eq!(store.list_sessions().unwrap().len(), 2);
    assert!(store.delete_session(&created.id).unwrap());
    assert!(!store.delete_session(&created.id).unwrap(), "second delete is a no-op");
    assert!(store.get_session(&created.id).unwrap().is_none());
    assert_eq!(store.list_sessions().unwrap().len(), 1);
    assert!(store.events(&created.id, None, 10).unwrap().is_none());
    assert!(store.update_session(&created.id, &SessionUpdateRequest::default()).unwrap().is_none());
    let e = store.create_send(&created.id, &send_req("x"), vec![]).unwrap_err();
    assert!(is_api_code(&e, ErrorCode::SessionNotFound));
}

#[test]
fn delete_purges_entries_and_jobs() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let resp = store.create_send(&sid, &send_req("p"), vec![]).unwrap();
    assert_eq!(store.active_job_count().unwrap(), 1);
    assert!(store.delete_session(&sid).unwrap());
    assert_eq!(store.active_job_count().unwrap(), 0);
    assert!(store.get_job(&resp.local_job_id).unwrap().is_none());
    assert!(store.get_entry(&sid, &resp.user_entry_id).unwrap().is_none());
}

#[test]
fn create_send_makes_two_entries_and_a_job() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let mut req = send_req("  Кот   в космосе\nс гитарой ");
    req.params = Some(json!({"size": "1024x1024"}).as_object().unwrap().clone());
    let resp = store.create_send(&sid, &req, vec![]).unwrap();
    assert!(!resp.replayed);
    assert!(resp.user_entry_id.starts_with("ent_"));
    assert!(resp.assistant_entry_id.starts_with("ent_"));
    assert!(resp.local_job_id.starts_with("lj_"));

    let job = store.get_job(&resp.local_job_id).unwrap().unwrap();
    assert_eq!(job.phase, LocalPhase::Preparing);
    assert!(job.active);
    assert_eq!(job.entry_id, resp.assistant_entry_id);
    assert_eq!(store.active_job_count().unwrap(), 1);

    let page = store.events(&sid, None, 100).unwrap().unwrap();
    assert_eq!(page.entries.len(), 2);
    let (u, a) = (&page.entries[0], &page.entries[1]);
    assert_eq!((u.role, a.role), (EntryRole::User, EntryRole::Assistant));
    assert_eq!((u.seq, a.seq), (1, 2));
    assert_eq!(u.text, "  Кот   в космосе\nс гитарой ");
    assert_eq!(u.params.as_ref().unwrap()["size"], "1024x1024");
    assert_eq!(a.status, Some(EntryStatus::Queued));
    assert_eq!(a.local_job_id.as_deref(), Some(resp.local_job_id.as_str()));
    assert_eq!(a.download_state, Some(DownloadState::None));
    assert_eq!(page.session.entry_count, 2);
    assert_eq!(page.session.active_jobs, 1);
    // The default title is replaced by the first prompt (whitespace collapsed).
    assert_eq!(page.session.title, "Кот в космосе с гитарой");

    // The accepted request is kept for the runner.
    let rt = store.get_job_runtime(&resp.local_job_id).unwrap().unwrap();
    assert_eq!(rt.request.unwrap()["prompt"], "  Кот   в космосе\nс гитарой ");

    // A later prompt does not rename the chat.
    store.create_send(&sid, &send_req("другой"), vec![]).unwrap();
    assert_eq!(store.get_session(&sid).unwrap().unwrap().title, "Кот в космосе с гитарой");
}

#[test]
fn explicit_title_is_not_overwritten_by_first_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let s = store.create_session(&SessionCreateRequest { title: Some("Мой".into()), ..Default::default() }).unwrap();
    store.create_send(&s.id, &send_req("prompt"), vec![]).unwrap();
    assert_eq!(store.get_session(&s.id).unwrap().unwrap().title, "Мой");
}

#[test]
fn repeated_client_request_id_replays_the_response() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let mut req = send_req("a");
    req.client_request_id = Some("req-1".into());
    let first = store.create_send(&sid, &req, vec![]).unwrap();
    let again = store.create_send(&sid, &req, vec![]).unwrap();
    assert!(again.replayed);
    assert_eq!(
        (again.user_entry_id, again.assistant_entry_id, again.local_job_id),
        (first.user_entry_id, first.assistant_entry_id, first.local_job_id)
    );
    assert_eq!(store.events(&sid, None, 100).unwrap().unwrap().entries.len(), 2);
    assert_eq!(store.list_jobs(Some(&sid), None).unwrap().len(), 1);

    // Another session may reuse the same client request id.
    let other = new_session(&store);
    assert!(!store.create_send(&other, &req, vec![]).unwrap().replayed);
}

#[test]
fn events_cursor_paging_with_limit_and_has_more() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    for i in 1..=5 {
        store.upsert_entry(&sid, &user_entry(&format!("ent_{i}"), &format!("t{i}"))).unwrap();
    }
    let epoch = store.epoch().unwrap();

    let p1 = store.events(&sid, None, 2).unwrap().unwrap();
    assert!(!p1.reset);
    assert!(p1.has_more);
    assert_eq!(p1.entries.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![1, 2]);
    assert_eq!(p1.cursor, format!("{epoch}:2"));

    let p2 = store.events(&sid, Some(&p1.cursor), 2).unwrap().unwrap();
    assert!(p2.has_more);
    assert_eq!(p2.entries.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(), vec!["t3", "t4"]);

    // Exactly the remaining count: no more pages.
    let p3 = store.events(&sid, Some(&p2.cursor), 1).unwrap().unwrap();
    assert!(!p3.has_more);
    assert_eq!(p3.entries.len(), 1);
    assert_eq!(p3.cursor, format!("{epoch}:5"));

    // Nothing new: empty page, same cursor.
    let p4 = store.events(&sid, Some(&p3.cursor), 10).unwrap().unwrap();
    assert!(p4.entries.is_empty() && !p4.has_more && !p4.reset);
    assert_eq!(p4.cursor, p3.cursor);

    // limit 0 means the default page, not an empty one.
    assert_eq!(store.events(&sid, None, 0).unwrap().unwrap().entries.len(), 5);
}

#[test]
fn updated_entry_reappears_with_a_higher_seq() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let seq1 = store.upsert_entry(&sid, &user_entry("ent_a", "one")).unwrap();
    store.upsert_entry(&sid, &user_entry("ent_b", "two")).unwrap();
    let page = store.events(&sid, None, 10).unwrap().unwrap();
    let cursor = page.cursor.clone();
    assert_eq!(page.entries.len(), 2);

    let mut changed = user_entry("ent_a", "one (edited)");
    changed.ts = 42; // creation time never changes
    let seq3 = store.upsert_entry(&sid, &changed).unwrap();
    assert!(seq3 > seq1);

    let page = store.events(&sid, Some(&cursor), 10).unwrap().unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].id, "ent_a");
    assert_eq!(page.entries[0].seq, seq3);
    assert_eq!(page.entries[0].text, "one (edited)");
    assert_eq!(page.entries[0].ts, 1_700_000_000_000);
    // Still two entries in the session.
    assert_eq!(page.session.entry_count, 2);
}

#[test]
fn identical_rewrites_do_not_produce_duplicate_events() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let e = user_entry("ent_a", "same");
    let s1 = store.upsert_entry(&sid, &e).unwrap();
    let cursor = store.events(&sid, None, 10).unwrap().unwrap().cursor;
    assert_eq!(store.upsert_entry(&sid, &e).unwrap(), s1);
    assert_eq!(store.upsert_entry(&sid, &e).unwrap(), s1);
    let page = store.events(&sid, Some(&cursor), 10).unwrap().unwrap();
    assert!(page.entries.is_empty());
    assert_eq!(page.cursor, cursor);

    // Same for save_job: saving an unchanged job leaves the feed alone.
    let resp = store.create_send(&sid, &send_req("p"), vec![]).unwrap();
    let cursor = store.events(&sid, None, 100).unwrap().unwrap().cursor;
    let job = store.get_job(&resp.local_job_id).unwrap().unwrap();
    store.save_job(&job, EntryPatch::default()).unwrap();
    store.save_job(&job, EntryPatch::default()).unwrap();
    assert!(store.events(&sid, Some(&cursor), 100).unwrap().unwrap().entries.is_empty());
}

#[test]
fn upsert_into_unknown_session_or_foreign_entry_fails() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let other = new_session(&store);
    let e = store.upsert_entry("chs_NOPE", &user_entry("ent_a", "x")).unwrap_err();
    assert!(is_api_code(&e, ErrorCode::SessionNotFound));
    store.upsert_entry(&sid, &user_entry("ent_a", "x")).unwrap();
    assert!(store.upsert_entry(&other, &user_entry("ent_a", "y")).is_err());
    assert!(store.upsert_entry(&sid, &user_entry("", "y")).is_err());
}

#[test]
fn foreign_epoch_malformed_and_ahead_cursors_reset() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("daemon.db");
    let store = Store::open(&path).unwrap();
    let sid = new_session(&store);
    store.upsert_entry(&sid, &user_entry("ent_a", "x")).unwrap();
    store.upsert_entry(&sid, &user_entry("ent_b", "y")).unwrap();
    let epoch = store.epoch().unwrap();

    let bad_cursors = [
        "garbage".to_string(),
        String::new(),
        ":3".to_string(),
        format!("{epoch}:"),
        format!("{epoch}:abc"),
        "otherepoch:1".to_string(),
        format!("{epoch}:99"),
    ];
    for bad in &bad_cursors {
        let page = store.events(&sid, Some(bad.as_str()), 10).unwrap().unwrap();
        assert!(page.reset, "cursor {bad:?} must reset");
        assert_eq!(page.entries.len(), 2, "reset restarts from the beginning");
        assert_eq!(page.cursor, format!("{epoch}:2"));
    }
    let ok = store.events(&sid, Some(&format!("{epoch}:2")), 10).unwrap().unwrap();
    assert!(!ok.reset);

    // Reset with an empty feed still hands out a valid start cursor.
    let empty = new_session(&store);
    let page = store.events(&empty, Some("garbage"), 10).unwrap().unwrap();
    assert!(page.reset && page.entries.is_empty());
    assert_eq!(page.cursor, format!("{epoch}:0"));
}

#[test]
fn recreated_database_changes_epoch_and_resets_old_cursors() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("daemon.db");
    let (old_cursor, old_epoch) = {
        let store = Store::open(&path).unwrap();
        let sid = new_session(&store);
        store.upsert_entry(&sid, &user_entry("ent_a", "x")).unwrap();
        (store.events(&sid, None, 10).unwrap().unwrap().cursor, store.epoch().unwrap())
    };
    for suffix in ["", "-wal", "-shm"] {
        let mut p = path.clone().into_os_string();
        p.push(suffix);
        let _ = std::fs::remove_file(p);
    }
    let store = Store::open(&path).unwrap();
    assert_ne!(store.epoch().unwrap(), old_epoch);
    // A client that remembered the old cursor asks for a session id that happens to exist again.
    let sid = new_session(&store);
    store.upsert_entry(&sid, &user_entry("ent_z", "fresh")).unwrap();
    let page = store.events(&sid, Some(&old_cursor), 10).unwrap().unwrap();
    assert!(page.reset);
    assert_eq!(page.entries.len(), 1);
}

#[test]
fn garbage_file_is_moved_aside_and_recreated() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("daemon.db");
    std::fs::write(&path, b"this is definitely not a sqlite database, just some text padding it out to a few hundred bytes. ".repeat(20)).unwrap();
    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
    assert!(store.list_sessions().unwrap().is_empty());
    let aside = std::fs::read_dir(dir.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .any(|e| e.file_name().to_string_lossy().starts_with("daemon.db.corrupt-"));
    assert!(aside, "the unreadable file is preserved for inspection");
}

fn job_of(store: &Store, id: &str) -> LocalJob {
    store.get_job(id).unwrap().unwrap()
}

fn status_after(store: &Store, sid: &str, job: &LocalJob) -> Entry {
    store.save_job(job, EntryPatch::default()).unwrap();
    store.get_entry(sid, &job.entry_id).unwrap().unwrap()
}

#[test]
fn save_job_derives_the_assistant_entry() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let resp = store.create_send(&sid, &send_req("p"), vec![]).unwrap();
    let mut job = job_of(&store, &resp.local_job_id);

    // tracking + pending -> running, server job id and money copied.
    job.phase = LocalPhase::Tracking;
    job.server_job_id = Some("job_ABC".into());
    job.server_state = Some(JobState::Pending);
    job.progress = 40;
    job.eta_seconds = Some(12);
    job.estimate = Some("0.040000".into());
    job.kind = JobKind::Video;
    let e = status_after(&store, &sid, &job);
    assert_eq!(e.status, Some(EntryStatus::Running));
    assert_eq!(e.job_id.as_deref(), Some("job_ABC"));
    assert_eq!((e.progress, e.eta_seconds), (Some(40), Some(12)));
    assert_eq!(e.estimate.as_deref(), Some("0.040000"));
    assert_eq!(e.kind, Some(JobKind::Video));
    assert!(store.find_job_by_server_id("job_ABC").unwrap().is_some());

    // eta unknown again -> field disappears.
    job.eta_seconds = None;
    assert_eq!(status_after(&store, &sid, &job).eta_seconds, None);

    // tracking + queued -> queued.
    job.server_state = Some(JobState::Queued);
    assert_eq!(status_after(&store, &sid, &job).status, Some(EntryStatus::Queued));

    // succeeded, downloading -> running; results arrive through the patch.
    job.phase = LocalPhase::Downloading;
    job.server_state = Some(JobState::Succeeded);
    job.cost = Some("0.035000".into());
    job.download.state = DownloadState::Downloading;
    let e = status_after(&store, &sid, &job);
    assert_eq!(e.status, Some(EntryStatus::Running));
    assert!(job_of(&store, &job.id).active);

    job.phase = LocalPhase::Finished;
    job.progress = 100;
    job.download.state = DownloadState::Done;
    let results = json!([{"ref": "job_ABC-0", "n": 0, "kind": "image", "mime": "image/png", "bytes": 10, "sha256": "ab".repeat(32)}]);
    store.save_job(&job, EntryPatch::with("results", results)).unwrap();
    let e = store.get_entry(&sid, &job.entry_id).unwrap().unwrap();
    assert_eq!(e.status, Some(EntryStatus::Done));
    assert_eq!(e.cost.as_deref(), Some("0.035000"));
    assert_eq!(e.results.as_ref().unwrap()[0].r#ref, "job_ABC-0");
    assert_eq!(e.download_state, Some(DownloadState::Done));
    assert!(!job_of(&store, &job.id).active, "active is derived from phase and download state");
    assert_eq!(store.active_job_count().unwrap(), 0);

    // A later save without the patch keeps results? No: results are runner-owned and stay in the entry.
    let e = status_after(&store, &sid, &job);
    assert!(e.results.is_some());
    // null removes a patched field.
    store.save_job(&job, EntryPatch::with("results", json!(null))).unwrap();
    assert!(store.get_entry(&sid, &job.entry_id).unwrap().unwrap().results.is_none());
}

#[test]
fn failed_download_keeps_done_status_and_cost() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let resp = store.create_send(&sid, &send_req("p"), vec![]).unwrap();
    let mut job = job_of(&store, &resp.local_job_id);
    job.phase = LocalPhase::Downloading;
    job.server_job_id = Some("job_X".into());
    job.server_state = Some(JobState::Succeeded);
    job.cost = Some("0.100000".into());

    job.download.state = DownloadState::Failed;
    let e = status_after(&store, &sid, &job);
    assert_eq!(e.status, Some(EntryStatus::Done));
    assert_eq!(e.error_code, Some(ErrorCode::DownloadFailed));
    assert_eq!(e.cost.as_deref(), Some("0.100000"));
    assert!(!job_of(&store, &job.id).active);

    job.download.state = DownloadState::Expired;
    let e = status_after(&store, &sid, &job);
    assert_eq!(e.status, Some(EntryStatus::Done));
    assert_eq!(e.error_code, Some(ErrorCode::AssetExpired));
    assert_eq!(e.cost.as_deref(), Some("0.100000"));
}

#[test]
fn terminal_states_map_to_entry_statuses() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let cases = [
        (LocalPhase::Rejected, None, EntryStatus::Failed),
        (LocalPhase::Canceled, None, EntryStatus::Canceled),
        (LocalPhase::Finished, Some(JobState::Failed), EntryStatus::Failed),
        (LocalPhase::Finished, Some(JobState::Expired), EntryStatus::Failed),
        (LocalPhase::Finished, Some(JobState::Canceled), EntryStatus::Canceled),
        (LocalPhase::Finished, Some(JobState::OutcomeUnknown), EntryStatus::Unknown),
        (LocalPhase::Uploading, None, EntryStatus::Queued),
        (LocalPhase::Submitting, None, EntryStatus::Queued),
    ];
    for (phase, server_state, want) in cases {
        let resp = store.create_send(&sid, &send_req("p"), vec![]).unwrap();
        let mut job = job_of(&store, &resp.local_job_id);
        job.phase = phase;
        job.server_state = server_state;
        job.error = (want == EntryStatus::Failed)
            .then(|| JobError { code: ErrorCode::InsufficientBalance, message: "нет средств".into(), retryable: None, details: None });
        let e = status_after(&store, &sid, &job);
        assert_eq!(e.status, Some(want), "{phase:?} {server_state:?}");
        if want == EntryStatus::Failed {
            assert_eq!(e.error_code, Some(ErrorCode::InsufficientBalance));
            assert_eq!(e.error_message.as_deref(), Some("нет средств"));
        }
    }
}

#[test]
fn save_job_for_a_deleted_session_fails() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let resp = store.create_send(&sid, &send_req("p"), vec![]).unwrap();
    let job = job_of(&store, &resp.local_job_id);
    store.delete_session(&sid).unwrap();
    let e = store.save_job(&job, EntryPatch::default()).unwrap_err();
    assert!(is_api_code(&e, ErrorCode::SessionNotFound));
}

#[test]
fn job_queries_filter_by_session_and_activity() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let (a, b) = (new_session(&store), new_session(&store));
    let ja = store.create_send(&a, &send_req("1"), vec![]).unwrap().local_job_id;
    let jb = store.create_send(&b, &send_req("2"), vec![]).unwrap().local_job_id;
    let mut done = job_of(&store, &ja);
    done.phase = LocalPhase::Finished;
    done.server_state = Some(JobState::Succeeded);
    done.download.state = DownloadState::Done;
    store.save_job(&done, EntryPatch::default()).unwrap();

    assert_eq!(store.list_jobs(None, None).unwrap().len(), 2);
    assert_eq!(store.list_jobs(Some(&a), None).unwrap().len(), 1);
    let active = store.list_jobs(None, Some(true)).unwrap();
    assert_eq!(active.iter().map(|j| j.id.as_str()).collect::<Vec<_>>(), vec![jb.as_str()]);
    let inactive = store.list_jobs(None, Some(false)).unwrap();
    assert_eq!(inactive[0].id, ja);
    assert_eq!(store.active_job_count().unwrap(), 1);
    assert_eq!(store.get_session(&a).unwrap().unwrap().active_jobs, 0);
    assert_eq!(store.get_session(&b).unwrap().unwrap().active_jobs, 1);
}

#[test]
fn crash_recovery_resumes_transient_jobs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("daemon.db");
    let (uploading, downloading, finished);
    {
        let store = Store::open(&path).unwrap();
        let sid = new_session(&store);

        // Mid-upload when the process died.
        uploading = store.create_send(&sid, &send_req("up"), vec![]).unwrap().local_job_id;
        let mut j = job_of(&store, &uploading);
        j.phase = LocalPhase::Uploading;
        let rt = JobRuntime { retries: 3, next_attempt_at: Some(5_000), ..store.get_job_runtime(&uploading).unwrap().unwrap() };
        store.save_job_with_runtime(&j, EntryPatch::default(), Some(&rt)).unwrap();

        // Mid-download: asset 0 done, asset 1 transferring.
        downloading = store.create_send(&sid, &send_req("dl"), vec![]).unwrap().local_job_id;
        let mut j = job_of(&store, &downloading);
        j.phase = LocalPhase::Downloading;
        j.server_job_id = Some("job_D".into());
        j.server_state = Some(JobState::Succeeded);
        j.download.state = DownloadState::Downloading;
        j.download.total = 2;
        let rt = JobRuntime {
            assets: vec![
                AssetProgress { n: 0, state: AssetState::Done, attempts: 1, bytes_done: 10, error: None, asset: None },
                AssetProgress { n: 1, state: AssetState::InProgress, attempts: 2, bytes_done: 4, error: None, asset: None },
            ],
            ..Default::default()
        };
        store.save_job_with_runtime(&j, EntryPatch::default(), Some(&rt)).unwrap();

        // Already finished: must not come back.
        finished = store.create_send(&sid, &send_req("fin"), vec![]).unwrap().local_job_id;
        let mut j = job_of(&store, &finished);
        j.phase = LocalPhase::Finished;
        j.server_state = Some(JobState::Failed);
        store.save_job(&j, EntryPatch::default()).unwrap();
    } // dropped without any shutdown step: simulates the process dying

    let store = Store::open(&path).unwrap();
    assert_eq!(store.active_job_count().unwrap(), 2);
    let active: Vec<String> = store.list_jobs(None, Some(true)).unwrap().into_iter().map(|j| j.id).collect();
    assert!(active.contains(&uploading) && active.contains(&downloading) && !active.contains(&finished));

    // `recover` lists the same jobs, oldest first, for the runner.
    let resume = store.recover().unwrap();
    assert_eq!(resume, vec![uploading.clone(), downloading.clone()]);

    // The transferring asset is pending again; finished assets and counters are untouched.
    let rt = store.get_job_runtime(&downloading).unwrap().unwrap();
    assert_eq!(rt.assets[0].state, AssetState::Done);
    assert_eq!(rt.assets[1].state, AssetState::Pending);
    assert_eq!(rt.assets[1].bytes_done, 4);
    let rt = store.get_job_runtime(&uploading).unwrap().unwrap();
    assert_eq!((rt.retries, rt.next_attempt_at), (3, Some(5_000)));
    assert!(rt.request.is_some());

    // Backoff persists: the uploading job is not due before its next attempt time.
    let due_now: Vec<String> = store.due_jobs(1_000).unwrap().into_iter().map(|j| j.id).collect();
    assert_eq!(due_now, vec![downloading.clone()]);
    let due_later: Vec<String> = store.due_jobs(5_000).unwrap().into_iter().map(|j| j.id).collect();
    assert_eq!(due_later, vec![uploading.clone(), downloading.clone()]);
}

#[test]
fn runtime_is_replaced_and_backoff_cleared_when_job_ends() {
    let dir = tempfile::tempdir().unwrap();
    let store = open(&dir);
    let sid = new_session(&store);
    let id = store.create_send(&sid, &send_req("p"), vec![]).unwrap().local_job_id;
    let rt = JobRuntime { retries: 2, next_attempt_at: Some(9_999_999_999_999), ..Default::default() };
    assert!(store.set_job_runtime(&id, &rt).unwrap());
    assert!(!store.set_job_runtime("lj_NOPE", &rt).unwrap());
    assert!(store.due_jobs(1_000).unwrap().is_empty());

    let mut job = job_of(&store, &id);
    job.phase = LocalPhase::Canceled;
    store.save_job(&job, EntryPatch::default()).unwrap();
    assert!(store.due_jobs(i64::MAX).unwrap().is_empty());
    assert_eq!(store.get_job_runtime(&id).unwrap().unwrap().retries, 2);
}
