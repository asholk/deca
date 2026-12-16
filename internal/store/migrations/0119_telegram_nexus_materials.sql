CREATE TABLE telegram_nexus_materials (
    binding TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    file_id TEXT NOT NULL,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    saved_path TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (binding, message_id)
) WITHOUT ROWID;
