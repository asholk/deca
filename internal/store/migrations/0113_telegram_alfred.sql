CREATE TABLE IF NOT EXISTS telegram_alfred_copy (
    event TEXT NOT NULL,
    language TEXT NOT NULL,
    variant INTEGER NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (event, language, variant)
) STRICT;
