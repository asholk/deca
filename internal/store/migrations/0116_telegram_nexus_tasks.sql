CREATE TABLE telegram_nexus_tasks (
    owner TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'in_progress', 'done', 'dismissed')),
    result TEXT NOT NULL DEFAULT '',
    artifacts TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner, chat_id, thread_id, message_id)
);

CREATE INDEX idx_telegram_nexus_tasks_board
    ON telegram_nexus_tasks (owner, chat_id, status, updated_at DESC);

CREATE TABLE telegram_nexus_task_messages (
    owner TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    PRIMARY KEY (owner, chat_id, thread_id, message_id)
);
