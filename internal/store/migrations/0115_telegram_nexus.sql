CREATE TABLE telegram_nexus (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    topics TEXT NOT NULL CHECK (json_valid(topics))
);

CREATE TABLE project_teams (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL
);

ALTER TABLE projects ADD COLUMN team_code TEXT REFERENCES project_teams(code);
