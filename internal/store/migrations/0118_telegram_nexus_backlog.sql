CREATE TABLE telegram_nexus_backlog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    project TEXT NOT NULL,
    project_key TEXT NOT NULL,
    title TEXT NOT NULL,
    title_key TEXT NOT NULL,
    detail TEXT NOT NULL,
    search_text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (owner, project_key, title_key)
);

CREATE INDEX idx_telegram_nexus_backlog_owner ON telegram_nexus_backlog(owner, id DESC);
