// Daemon state in SQLite (daemon-modules.md "store.rs"): chat sessions, entries with seq, local jobs.
//
// Layout (schema.rs): `meta` (epoch), `sessions` (tombstones via `deleted`), `entries` (+ `session_seq`
// counters), `local_jobs` (+ runner state), `send_requests` (idempotent send replays). WAL, one
// connection behind a mutex, every multi-row write in a transaction. All calls are short; call from
// async code through `spawn_blocking`.
//
// Event feed: every entry has a per-session monotonic `seq` that is bumped on each *real* change of the
// entry (an identical rewrite is a no-op, so clients never see duplicate events). The feed cursor is
// "<epoch>:<seq>"; the epoch is generated together with the database file.
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value};

use crate::error::{ApiError, ErrorCode};
use crate::ids::{new_id, random_hex};
use crate::wire::{
    DownloadState, Entry, EntryReference, EntryRole, EntryStatus, EventsPage, JobKind, LocalDownload, LocalJob,
    LocalPhase, SendRequest, SendResponse, SessionCreateRequest, SessionDefaults, SessionInfo,
    SessionUpdateRequest,
};

mod derive;
mod schema;

pub use derive::{AssetProgress, AssetState, JobOwner, JobRuntime, entry_status, is_active};
pub use schema::{MIGRATIONS, SCHEMA_VERSION};

/// Title of a session created without one (replaced by the first prompt of the chat).
pub const DEFAULT_TITLE: &str = "Новый чат";
/// Max characters of a title derived from the first prompt.
const AUTO_TITLE_CHARS: usize = 60;
/// `jobs.list` cap.
const MAX_JOB_LIST: i64 = 500;
/// Page size when `limit` is 0; hard cap of a page.
const DEFAULT_EVENTS_LIMIT: u32 = 200;
const MAX_EVENTS_LIMIT: u32 = 1000;

/// Changes applied to the assistant entry when a job is saved (status, progress, results, error).
///
/// `fields` are camelCase `Entry` keys merged over the job-derived fields; a `null` value removes the
/// key. `id`, `seq` and `ts` are ignored. Example: `{"results": [...]}`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EntryPatch {
    pub fields: serde_json::Map<String, serde_json::Value>,
}

impl EntryPatch {
    /// Patch that only sets the given key.
    pub fn with(key: &str, value: Value) -> Self {
        let mut fields = Map::new();
        fields.insert(key.to_string(), value);
        EntryPatch { fields }
    }
}

pub struct Store {
    conn: Mutex<rusqlite::Connection>,
    epoch: String,
}

fn api_err(code: ErrorCode, msg: &str) -> anyhow::Error {
    ApiError::new(code, msg).into()
}

fn session_not_found() -> anyhow::Error {
    api_err(ErrorCode::SessionNotFound, "Чат не найден")
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn is_corrupt(e: &anyhow::Error) -> bool {
    use rusqlite::ErrorCode as Ec;
    matches!(
        e.downcast_ref::<rusqlite::Error>(),
        Some(rusqlite::Error::SqliteFailure(f, _)) if matches!(f.code, Ec::NotADatabase | Ec::DatabaseCorrupt)
    )
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

fn conv_err(idx: usize, e: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, Box::new(e))
}

/// Stored send response for `(session, key)` marked as a replay.
fn stored_send(conn: &Connection, session_id: &str, key: &str) -> Result<Option<SendResponse>> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT response_json FROM send_requests WHERE session_id = ?1 AND client_request_id = ?2",
            params![session_id, key],
            |r| r.get(0),
        )
        .optional()?;
    let Some(json) = stored else { return Ok(None) };
    let mut resp: SendResponse = serde_json::from_str(&json).context("corrupt send replay")?;
    resp.replayed = true;
    Ok(Some(resp))
}

fn session_from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<SessionInfo> {
    let defaults: String = r.get(3)?;
    Ok(SessionInfo {
        id: r.get(0)?,
        title: r.get(1)?,
        project_name: r.get(2)?,
        defaults: serde_json::from_str(&defaults).map_err(|e| conv_err(3, e))?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
        entry_count: r.get::<_, i64>(6)? as u64,
        active_jobs: r.get::<_, i64>(7)? as u64,
    })
}

const SESSION_SELECT: &str = "SELECT s.id, s.title, s.project_name, s.defaults_json, s.created_at, s.updated_at,
        (SELECT COUNT(*) FROM entries e WHERE e.session_id = s.id),
        (SELECT COUNT(*) FROM local_jobs j WHERE j.session_id = s.id AND j.active = 1)
     FROM sessions s";

fn load_session(conn: &Connection, id: &str) -> Result<Option<SessionInfo>> {
    let sql = format!("{SESSION_SELECT} WHERE s.id = ?1 AND s.deleted = 0");
    Ok(conn.query_row(&sql, [id], session_from_row).optional()?)
}

fn session_exists(conn: &Connection, id: &str) -> Result<bool> {
    Ok(conn
        .query_row("SELECT 1 FROM sessions WHERE id = ?1 AND deleted = 0", [id], |_| Ok(()))
        .optional()?
        .is_some())
}

fn touch_session(conn: &Connection, id: &str) -> Result<()> {
    conn.execute("UPDATE sessions SET updated_at = ?2 WHERE id = ?1", params![id, now_rfc3339()])?;
    Ok(())
}

fn bump_seq(conn: &Connection, session_id: &str) -> Result<u64> {
    let seq: i64 = conn.query_row(
        "INSERT INTO session_seq (session_id, last_seq) VALUES (?1, 1)
         ON CONFLICT(session_id) DO UPDATE SET last_seq = last_seq + 1
         RETURNING last_seq",
        [session_id],
        |r| r.get(0),
    )?;
    Ok(seq as u64)
}

fn last_seq(conn: &Connection, session_id: &str) -> Result<u64> {
    let seq: Option<i64> =
        conn.query_row("SELECT last_seq FROM session_seq WHERE session_id = ?1", [session_id], |r| r.get(0)).optional()?;
    Ok(seq.unwrap_or(0).max(0) as u64)
}

/// Entry -> stored body (camelCase JSON without id/seq).
fn entry_body(e: &Entry) -> Result<Map<String, Value>> {
    match serde_json::to_value(e)? {
        Value::Object(mut m) => {
            m.remove("id");
            m.remove("seq");
            Ok(m)
        }
        _ => bail!("entry did not serialize to an object"),
    }
}

/// Stored body -> Entry with id/seq filled in.
fn parse_entry(id: &str, seq: u64, body_json: &str) -> Result<Entry> {
    let mut m: Map<String, Value> = serde_json::from_str(body_json).context("corrupt entry body")?;
    m.insert("id".into(), Value::String(id.to_string()));
    m.insert("seq".into(), Value::from(seq));
    serde_json::from_value(Value::Object(m)).context("corrupt entry body")
}

/// Round-trips a body through `Entry` so unknown keys are dropped and the form is canonical.
fn normalize_body(body: Map<String, Value>) -> Result<Map<String, Value>> {
    let mut m = body;
    m.insert("id".into(), Value::String(String::new()));
    m.insert("seq".into(), Value::from(0u64));
    let e: Entry = serde_json::from_value(Value::Object(m))
        .map_err(|e| api_err(ErrorCode::BadRequest, &format!("Некорректная запись: {e}")))?;
    entry_body(&e)
}

/// Inserts or updates an entry. A real change bumps the session seq and touches the session; an
/// identical rewrite returns the stored seq untouched. `ts` of an existing entry never changes.
fn write_entry(conn: &Connection, session_id: &str, id: &str, mut body: Map<String, Value>) -> Result<u64> {
    let existing: Option<(i64, String, String)> = conn
        .query_row("SELECT seq, body_json, session_id FROM entries WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()?;
    match existing {
        Some((seq, old_json, owner)) => {
            if owner != session_id {
                return Err(api_err(ErrorCode::BadRequest, "Запись принадлежит другому чату"));
            }
            let old: Map<String, Value> = serde_json::from_str(&old_json).context("corrupt entry body")?;
            if let Some(ts) = old.get("ts") {
                body.insert("ts".into(), ts.clone());
            }
            if old == body {
                return Ok(seq as u64);
            }
            let new_seq = bump_seq(conn, session_id)?;
            conn.execute(
                "UPDATE entries SET seq = ?2, body_json = ?3 WHERE id = ?1",
                params![id, new_seq as i64, serde_json::to_string(&body)?],
            )?;
            touch_session(conn, session_id)?;
            Ok(new_seq)
        }
        None => {
            let role = body.get("role").and_then(Value::as_str).unwrap_or("assistant").to_string();
            let ts = body.get("ts").and_then(Value::as_i64).unwrap_or_else(now_ms);
            let new_seq = bump_seq(conn, session_id)?;
            conn.execute(
                "INSERT INTO entries (id, session_id, seq, role, ts, body_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![id, session_id, new_seq as i64, role, ts, serde_json::to_string(&body)?],
            )?;
            touch_session(conn, session_id)?;
            Ok(new_seq)
        }
    }
}

/// Inserts or replaces the job row (and, when given, its runtime state).
fn store_job(conn: &Connection, job: &LocalJob, runtime: Option<&JobRuntime>) -> Result<()> {
    conn.execute(
        "INSERT INTO local_jobs (id, session_id, entry_id, server_job_id, body_json, active, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
            entry_id = excluded.entry_id, server_job_id = excluded.server_job_id, body_json = excluded.body_json,
            active = excluded.active, updated_at = excluded.updated_at",
        params![
            job.id,
            job.session_id,
            job.entry_id,
            job.server_job_id,
            serde_json::to_string(job)?,
            job.active as i64,
            job.created_at,
            job.updated_at
        ],
    )?;
    if let Some(rt) = runtime {
        conn.execute(
            "UPDATE local_jobs SET runtime_json = ?2, next_attempt_at = ?3 WHERE id = ?1",
            params![job.id, serde_json::to_string(rt)?, rt.next_attempt_at],
        )?;
    }
    if !job.active {
        conn.execute("UPDATE local_jobs SET next_attempt_at = NULL WHERE id = ?1", [&job.id])?;
    }
    Ok(())
}

fn parse_job(s: &str) -> Result<LocalJob> {
    serde_json::from_str(s).context("corrupt local job body")
}

fn query_jobs(conn: &Connection, sql: &str, p: impl rusqlite::Params) -> Result<Vec<LocalJob>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(p, |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.iter().map(|s| parse_job(s)).collect()
}

fn title_from_prompt(prompt: &str) -> Option<String> {
    let line = prompt.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() { None } else { Some(line.chars().take(AUTO_TITLE_CHARS).collect()) }
}

/// Parses "<epoch>:<seq>".
fn parse_cursor(c: &str) -> Option<(&str, u64)> {
    let (epoch, seq) = c.rsplit_once(':')?;
    if epoch.is_empty() || seq.is_empty() || !seq.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((epoch, seq.parse().ok()?))
}

impl Store {
    /// Opens (creating it if needed) the database, migrates it, and recovers interrupted jobs.
    /// A file that is not a SQLite database is moved aside (`<name>.corrupt-<ms>`) and recreated;
    /// the new database gets a new epoch, so clients reset their cursors.
    pub fn open(path: &Path) -> Result<Store> {
        if let Some(dir) = path.parent() {
            if !dir.as_os_str().is_empty() {
                std::fs::create_dir_all(dir).with_context(|| format!("cannot create {}", dir.display()))?;
            }
        }
        match Store::open_inner(path) {
            Err(e) if is_corrupt(&e) && path.exists() => {
                let aside = sibling(path, &format!(".corrupt-{}", now_ms()));
                tracing::warn!("daemon.db is corrupt, moving it to {}", aside.display());
                std::fs::rename(path, &aside).context("cannot move the corrupt database aside")?;
                // Stale WAL/SHM files must not be applied to the new database.
                let _ = std::fs::remove_file(sibling(path, "-wal"));
                let _ = std::fs::remove_file(sibling(path, "-shm"));
                Store::open_inner(path)
            }
            other => other,
        }
    }

    fn open_inner(path: &Path) -> Result<Store> {
        let mut conn = Connection::open(path).with_context(|| format!("cannot open {}", path.display()))?;
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get::<_, String>(0))?;
        conn.execute_batch("PRAGMA synchronous = NORMAL;")?;
        schema::migrate(&mut conn)?;
        conn.execute("INSERT OR IGNORE INTO meta (key, value) VALUES ('epoch', ?1)", [random_hex(8)])?;
        let epoch: String = conn.query_row("SELECT value FROM meta WHERE key = 'epoch'", [], |r| r.get(0))?;
        let store = Store { conn: Mutex::new(conn), epoch };
        store.recover()?;
        Ok(store)
    }

    fn lock(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Identity of this database file; part of every feed cursor.
    pub fn epoch(&self) -> Result<String> {
        Ok(self.epoch.clone())
    }

    /// `PRAGMA user_version` of the open database.
    pub fn schema_version(&self) -> Result<i64> {
        schema::user_version(&self.lock())
    }

    /// Crash recovery, run by `open`. Jobs that were mid-flight (`active`) are returned in creation
    /// order for the runner to resume; per-asset transfers that were running are reset to pending
    /// (partial `.part` files stay for Range resume) and a stale `active` flag is corrected.
    pub fn recover(&self) -> Result<Vec<String>> {
        let mut guard = self.lock();
        let tx = guard.transaction()?;
        let rows: Vec<(String, String, String)> = {
            let mut stmt = tx
                .prepare("SELECT id, body_json, runtime_json FROM local_jobs WHERE active = 1 ORDER BY created_at, id")?;
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?
        };
        let mut resume = Vec::new();
        for (id, body, runtime) in rows {
            let mut job = parse_job(&body)?;
            let mut rt: JobRuntime = serde_json::from_str(&runtime).unwrap_or_default();
            let mut changed = false;
            for a in rt.assets.iter_mut().filter(|a| a.state == AssetState::InProgress) {
                a.state = AssetState::Pending;
                changed = true;
            }
            let active = is_active(&job);
            if active != job.active {
                job.active = active;
                tx.execute(
                    "UPDATE local_jobs SET body_json = ?2, active = ?3 WHERE id = ?1",
                    params![id, serde_json::to_string(&job)?, active as i64],
                )?;
            }
            if changed {
                tx.execute(
                    "UPDATE local_jobs SET runtime_json = ?2 WHERE id = ?1",
                    params![id, serde_json::to_string(&rt)?],
                )?;
            }
            if active {
                resume.push(id);
            }
        }
        tx.commit()?;
        Ok(resume)
    }

    pub fn list_sessions(&self) -> Result<Vec<SessionInfo>> {
        let conn = self.lock();
        let sql = format!("{SESSION_SELECT} WHERE s.deleted = 0 ORDER BY s.updated_at DESC, s.id DESC");
        let mut stmt = conn.prepare(&sql)?;
        Ok(stmt.query_map([], session_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn create_session(&self, req: &SessionCreateRequest) -> Result<SessionInfo> {
        let conn = self.lock();
        let id = new_id("chs");
        let now = now_rfc3339();
        let title = req.title.clone().unwrap_or_else(|| DEFAULT_TITLE.to_string());
        let project = req.project_name.clone().flatten();
        let defaults: SessionDefaults = req.defaults.clone().unwrap_or_default();
        conn.execute(
            "INSERT INTO sessions (id, title, project_name, defaults_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![id, title, project, serde_json::to_string(&defaults)?, now],
        )?;
        load_session(&conn, &id)?.ok_or_else(session_not_found)
    }

    pub fn get_session(&self, id: &str) -> Result<Option<SessionInfo>> {
        load_session(&self.lock(), id)
    }

    pub fn update_session(&self, id: &str, req: &SessionUpdateRequest) -> Result<Option<SessionInfo>> {
        let mut guard = self.lock();
        let tx = guard.transaction()?;
        let Some(cur) = load_session(&tx, id)? else { return Ok(None) };
        let title = req.title.clone().unwrap_or(cur.title);
        let project = match &req.project_name {
            Some(p) => p.clone(),
            None => cur.project_name,
        };
        let defaults = req.defaults.clone().unwrap_or(cur.defaults);
        tx.execute(
            "UPDATE sessions SET title = ?2, project_name = ?3, defaults_json = ?4, updated_at = ?5 WHERE id = ?1",
            params![id, title, project, serde_json::to_string(&defaults)?, now_rfc3339()],
        )?;
        let out = load_session(&tx, id)?;
        tx.commit()?;
        Ok(out)
    }

    /// Leaves a tombstone row (ids are never reused) and purges entries, jobs and send replays.
    /// Returns false for an unknown or already deleted session. The caller refuses (daemon_busy) while
    /// the session has active jobs and removes the asset files.
    pub fn delete_session(&self, id: &str) -> Result<bool> {
        let mut guard = self.lock();
        let tx = guard.transaction()?;
        let n = tx.execute(
            "UPDATE sessions SET deleted = 1, deleted_at = ?2, title = '', project_name = NULL, defaults_json = '{}'
             WHERE id = ?1 AND deleted = 0",
            params![id, now_rfc3339()],
        )?;
        if n == 0 {
            return Ok(false);
        }
        for table in ["entries", "local_jobs", "send_requests", "session_seq"] {
            tx.execute(&format!("DELETE FROM {table} WHERE session_id = ?1"), [id])?;
        }
        tx.commit()?;
        Ok(true)
    }

    /// User entry + assistant entry + local job in one transaction (replay for a repeated client_request_id).
    /// The job kind defaults to image; use `create_send_kind` when the catalog says otherwise.
    pub fn create_send(&self, session_id: &str, req: &SendRequest, refs: Vec<EntryReference>) -> Result<SendResponse> {
        self.create_send_kind(session_id, req, refs, JobKind::Image)
    }

    /// Like `create_send` with the kind of the model (from the catalog). Fails with `session_not_found`
    /// for an unknown/deleted session. The accepted request is stored as `JobRuntime.request`.
    pub fn create_send_kind(
        &self,
        session_id: &str,
        req: &SendRequest,
        refs: Vec<EntryReference>,
        kind: JobKind,
    ) -> Result<SendResponse> {
        self.create_send_owned(session_id, req, refs, kind, None)
    }

    /// `create_send_kind` that also records the account the job belongs to (`JobRuntime.owner_*`).
    /// Without an owner the runner binds the job to the account it first runs under.
    pub fn create_send_owned(
        &self,
        session_id: &str,
        req: &SendRequest,
        refs: Vec<EntryReference>,
        kind: JobKind,
        owner: Option<&JobOwner>,
    ) -> Result<SendResponse> {
        let mut guard = self.lock();
        let tx = guard.transaction()?;
        let Some(session) = load_session(&tx, session_id)? else { return Err(session_not_found()) };

        if let Some(key) = &req.client_request_id {
            if let Some(resp) = stored_send(&tx, session_id, key)? {
                return Ok(resp);
            }
        }

        let ts = now_ms();
        let user_id = new_id("ent");
        let assistant_id = new_id("ent");
        let job_id = new_id("lj");
        let now = now_rfc3339();

        // The first prompt names a chat that still has the default title.
        if session.title == DEFAULT_TITLE && session.entry_count == 0 {
            if let Some(t) = title_from_prompt(&req.prompt) {
                tx.execute("UPDATE sessions SET title = ?2 WHERE id = ?1", params![session_id, t])?;
            }
        }

        let user = Entry {
            id: user_id.clone(),
            role: EntryRole::User,
            ts,
            text: req.prompt.clone(),
            model: Some(req.model.clone()),
            params: Some(req.params.clone().unwrap_or_default()),
            references: if refs.is_empty() { None } else { Some(refs) },
            ..Default::default()
        };
        write_entry(&tx, session_id, &user_id, entry_body(&user)?)?;

        let job = LocalJob {
            id: job_id.clone(),
            session_id: session_id.to_string(),
            entry_id: assistant_id.clone(),
            server_job_id: None,
            model: req.model.clone(),
            kind,
            phase: LocalPhase::Preparing,
            server_state: None,
            active: true,
            progress: 0,
            eta_seconds: None,
            estimate: None,
            cost: None,
            download: LocalDownload { state: DownloadState::None, ..Default::default() },
            error: None,
            created_at: now.clone(),
            updated_at: now,
        };
        let assistant = Entry {
            id: assistant_id.clone(),
            role: EntryRole::Assistant,
            ts: ts + 1,
            text: String::new(),
            model: Some(req.model.clone()),
            user_entry_id: Some(user_id.clone()),
            status: Some(EntryStatus::Queued),
            ..Default::default()
        };
        let mut body = entry_body(&assistant)?;
        derive::apply_job(&mut body, &job);
        write_entry(&tx, session_id, &assistant_id, normalize_body(body)?)?;

        let runtime = JobRuntime {
            request: Some(serde_json::to_value(req)?),
            user_entry_id: Some(user_id.clone()),
            owner_user_id: owner.map(|o| o.user_id.clone()),
            owner_server_url: owner.map(|o| o.server_url.clone()),
            ..Default::default()
        };
        store_job(&tx, &job, Some(&runtime))?;

        let resp = SendResponse {
            session_id: session_id.to_string(),
            user_entry_id: user_id,
            assistant_entry_id: assistant_id,
            local_job_id: job_id,
            replayed: false,
        };
        if let Some(key) = &req.client_request_id {
            tx.execute(
                "INSERT INTO send_requests (session_id, client_request_id, response_json) VALUES (?1, ?2, ?3)",
                params![session_id, key, serde_json::to_string(&resp)?],
            )?;
        }
        tx.commit()?;
        Ok(resp)
    }

    /// The stored response of an earlier send with this idempotency key (`replayed = true`), if any.
    /// Lets the daemon answer a repeated send before re-reading its reference files.
    pub fn find_send_replay(&self, session_id: &str, client_request_id: &str) -> Result<Option<SendResponse>> {
        let conn = self.lock();
        stored_send(&conn, session_id, client_request_id)
    }

    /// Writes an entry (insert or update by id). A real change gets a new, higher seq (returned);
    /// writing an identical entry is a no-op that returns the current seq. `ts` of an existing entry
    /// is kept. Fails with `session_not_found` for an unknown/deleted session.
    pub fn upsert_entry(&self, session_id: &str, entry: &Entry) -> Result<u64> {
        if entry.id.is_empty() {
            return Err(api_err(ErrorCode::BadRequest, "У записи нет id"));
        }
        let mut guard = self.lock();
        let tx = guard.transaction()?;
        if !session_exists(&tx, session_id)? {
            return Err(session_not_found());
        }
        let seq = write_entry(&tx, session_id, &entry.id, entry_body(entry)?)?;
        tx.commit()?;
        Ok(seq)
    }

    /// One entry with its current seq.
    pub fn get_entry(&self, session_id: &str, entry_id: &str) -> Result<Option<Entry>> {
        let conn = self.lock();
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT seq, body_json FROM entries WHERE id = ?1 AND session_id = ?2",
                params![entry_id, session_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        row.map(|(seq, body)| parse_entry(entry_id, seq as u64, &body)).transpose()
    }

    /// Cursor "<epoch>:<seq>"; wrong epoch / malformed / seq > last -> reset. None = unknown session.
    ///
    /// The page holds entries with seq > cursor.seq ordered by seq; `limit` (0 = default 200, max 1000)
    /// cuts it and sets `has_more`. On reset the page restarts from the beginning.
    pub fn events(&self, session_id: &str, after: Option<&str>, limit: u32) -> Result<Option<EventsPage>> {
        let conn = self.lock();
        let Some(session) = load_session(&conn, session_id)? else { return Ok(None) };
        let last = last_seq(&conn, session_id)?;
        let (start, reset) = match after {
            None => (0, false),
            Some(c) => match parse_cursor(c) {
                Some((epoch, seq)) if epoch == self.epoch && seq <= last => (seq, false),
                _ => (0, true),
            },
        };
        let limit = if limit == 0 { DEFAULT_EVENTS_LIMIT } else { limit.min(MAX_EVENTS_LIMIT) } as usize;
        let rows: Vec<(String, i64, String)> = {
            let mut stmt = conn.prepare(
                "SELECT id, seq, body_json FROM entries WHERE session_id = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3",
            )?;
            stmt.query_map(params![session_id, start as i64, limit as i64 + 1], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<rusqlite::Result<_>>()?
        };
        let has_more = rows.len() > limit;
        let entries = rows
            .iter()
            .take(limit)
            .map(|(id, seq, body)| parse_entry(id, *seq as u64, body))
            .collect::<Result<Vec<_>>>()?;
        let cursor_seq = entries.last().map(|e| e.seq).unwrap_or(start);
        Ok(Some(EventsPage {
            session_id: session_id.to_string(),
            session,
            entries,
            cursor: format!("{}:{}", self.epoch, cursor_seq),
            has_more,
            reset,
        }))
    }

    pub fn get_job(&self, id: &str) -> Result<Option<LocalJob>> {
        let conn = self.lock();
        let body: Option<String> =
            conn.query_row("SELECT body_json FROM local_jobs WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        body.map(|b| parse_job(&b)).transpose()
    }

    /// The local job that owns a server job id.
    pub fn find_job_by_server_id(&self, server_job_id: &str) -> Result<Option<LocalJob>> {
        let conn = self.lock();
        let body: Option<String> = conn
            .query_row("SELECT body_json FROM local_jobs WHERE server_job_id = ?1", [server_job_id], |r| r.get(0))
            .optional()?;
        body.map(|b| parse_job(&b)).transpose()
    }

    /// Newest first, at most 500.
    pub fn list_jobs(&self, session_id: Option<&str>, active: Option<bool>) -> Result<Vec<LocalJob>> {
        let conn = self.lock();
        query_jobs(
            &conn,
            "SELECT body_json FROM local_jobs
             WHERE (?1 IS NULL OR session_id = ?1) AND (?2 IS NULL OR active = ?2)
             ORDER BY created_at DESC, id DESC LIMIT ?3",
            params![session_id, active.map(|a| a as i64), MAX_JOB_LIST],
        )
    }

    /// Active jobs the runner may act on at `now_ms` (no backoff pending), oldest first.
    pub fn due_jobs(&self, now_ms: i64) -> Result<Vec<LocalJob>> {
        let conn = self.lock();
        query_jobs(
            &conn,
            "SELECT body_json FROM local_jobs
             WHERE active = 1 AND (next_attempt_at IS NULL OR next_attempt_at <= ?1)
             ORDER BY created_at, id",
            [now_ms],
        )
    }

    /// Runner state of a job (original request, retries, backoff, per-asset downloads).
    pub fn get_job_runtime(&self, id: &str) -> Result<Option<JobRuntime>> {
        let conn = self.lock();
        let json: Option<String> =
            conn.query_row("SELECT runtime_json FROM local_jobs WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        Ok(json.map(|j| serde_json::from_str(&j).unwrap_or_default()))
    }

    /// Replaces the runner state; false if the job does not exist.
    pub fn set_job_runtime(&self, id: &str, runtime: &JobRuntime) -> Result<bool> {
        let conn = self.lock();
        let n = conn.execute(
            "UPDATE local_jobs SET runtime_json = ?2, next_attempt_at = ?3 WHERE id = ?1",
            params![id, serde_json::to_string(runtime)?, runtime.next_attempt_at],
        )?;
        Ok(n > 0)
    }

    /// Saves the job and re-derives + upserts its assistant entry in one transaction.
    ///
    /// The entry gets the job-derived fields (status per the LocalJob mapping, progress, eta, estimate,
    /// cost, jobId, downloadState, errorCode/Message) and then `entry_patch` on top. `job.active` is
    /// recomputed from phase/download state. Fails with `session_not_found` if the session is gone.
    pub fn save_job(&self, job: &LocalJob, entry_patch: EntryPatch) -> Result<()> {
        self.save_job_with_runtime(job, entry_patch, None)
    }

    /// `save_job` that also replaces the runner state (when given) in the same transaction.
    pub fn save_job_with_runtime(
        &self,
        job: &LocalJob,
        entry_patch: EntryPatch,
        runtime: Option<&JobRuntime>,
    ) -> Result<()> {
        let mut job = job.clone();
        job.active = is_active(&job);
        let mut guard = self.lock();
        let tx = guard.transaction()?;
        if !session_exists(&tx, &job.session_id)? {
            return Err(session_not_found());
        }
        let stored: Option<String> = tx
            .query_row(
                "SELECT body_json FROM entries WHERE id = ?1 AND session_id = ?2",
                params![job.entry_id, job.session_id],
                |r| r.get(0),
            )
            .optional()?;
        let mut body: Map<String, Value> = match stored {
            Some(s) => serde_json::from_str(&s).context("corrupt entry body")?,
            None => {
                let mut m = Map::new();
                m.insert("role".into(), Value::String("assistant".into()));
                m.insert("ts".into(), Value::from(now_ms()));
                m.insert("text".into(), Value::String(String::new()));
                m.insert("model".into(), Value::String(job.model.clone()));
                m
            }
        };
        derive::apply_job(&mut body, &job);
        derive::apply_patch(&mut body, &entry_patch.fields);
        write_entry(&tx, &job.session_id, &job.entry_id, normalize_body(body)?)?;
        store_job(&tx, &job, runtime)?;
        tx.commit()?;
        Ok(())
    }

    pub fn active_job_count(&self) -> Result<u32> {
        let conn = self.lock();
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM local_jobs WHERE active = 1", [], |r| r.get(0))?;
        Ok(n as u32)
    }
}
