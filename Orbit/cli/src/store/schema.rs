// SQLite schema and migrations of daemon.db. The schema version lives in `PRAGMA user_version`;
// migration `i` (0-based) upgrades version `i` to `i + 1`. Append new migrations, never edit old ones.
use anyhow::{Result, bail};
use rusqlite::Connection;

/// Version 1: core tables (sessions, entries, per-session seq counters, local jobs, send replays).
const V1: &str = "
CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;

-- deleted = 1 is a tombstone: the row stays (ids are never reused), content is purged.
CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    project_name  TEXT,
    defaults_json TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    deleted       INTEGER NOT NULL DEFAULT 0,
    deleted_at    TEXT
);
CREATE INDEX sessions_updated ON sessions (deleted, updated_at DESC);

CREATE TABLE session_seq (
    session_id TEXT PRIMARY KEY,
    last_seq   INTEGER NOT NULL
) WITHOUT ROWID;

-- body_json = full Entry minus id/seq.
CREATE TABLE entries (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    seq        INTEGER NOT NULL,
    role       TEXT NOT NULL,
    ts         INTEGER NOT NULL,
    body_json  TEXT NOT NULL
);
CREATE UNIQUE INDEX entries_session_seq ON entries (session_id, seq);

-- body_json = full LocalJob; active mirrors LocalJob.active for cheap queries.
CREATE TABLE local_jobs (
    id            TEXT PRIMARY KEY,
    session_id    TEXT NOT NULL,
    entry_id      TEXT NOT NULL,
    server_job_id TEXT,
    body_json     TEXT NOT NULL,
    active        INTEGER NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
CREATE INDEX local_jobs_session ON local_jobs (session_id, created_at);
CREATE INDEX local_jobs_active ON local_jobs (active);

CREATE TABLE send_requests (
    session_id        TEXT NOT NULL,
    client_request_id TEXT NOT NULL,
    response_json     TEXT NOT NULL,
    PRIMARY KEY (session_id, client_request_id)
) WITHOUT ROWID;
";

/// Version 2: runner state of a job (original request, retries, per-asset download state, backoff).
const V2: &str = "
ALTER TABLE local_jobs ADD COLUMN runtime_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE local_jobs ADD COLUMN next_attempt_at INTEGER;
CREATE INDEX local_jobs_next ON local_jobs (active, next_attempt_at);
CREATE INDEX local_jobs_server_job ON local_jobs (server_job_id);
";

/// All migrations in order. Public so tests can build an old-version database.
pub const MIGRATIONS: &[&str] = &[V1, V2];

/// Current schema version (`PRAGMA user_version` after `migrate`).
pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

/// Reads `PRAGMA user_version`.
pub fn user_version(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("PRAGMA user_version", [], |r| r.get(0))?)
}

/// Brings the database to `SCHEMA_VERSION`; each step is its own transaction (version bump included).
pub fn migrate(conn: &mut Connection) -> Result<()> {
    let current = user_version(conn)?;
    if current > SCHEMA_VERSION {
        bail!("daemon.db has schema version {current}, this build supports up to {SCHEMA_VERSION}");
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current.max(0) as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.execute_batch(&format!("PRAGMA user_version = {}", i + 1))?;
        tx.commit()?;
    }
    Ok(())
}
