CREATE TABLE telegram_nexus_requests (
    request TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    binding TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE telegram_nexus_watches (
    request TEXT PRIMARY KEY,
    session TEXT NOT NULL,
    holder TEXT NOT NULL,
    requested INTEGER NOT NULL,
    prompt INTEGER NOT NULL DEFAULT 0,
    started INTEGER NOT NULL DEFAULT 0,
    last_phase TEXT NOT NULL DEFAULT ''
) WITHOUT ROWID;
