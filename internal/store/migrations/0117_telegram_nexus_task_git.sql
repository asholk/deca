ALTER TABLE telegram_nexus_tasks ADD COLUMN git_repo TEXT NOT NULL DEFAULT '';
ALTER TABLE telegram_nexus_tasks ADD COLUMN git_base TEXT NOT NULL DEFAULT '';
ALTER TABLE telegram_nexus_tasks ADD COLUMN git_commit TEXT NOT NULL DEFAULT '';
ALTER TABLE telegram_nexus_tasks ADD COLUMN completed_at INTEGER NOT NULL DEFAULT 0;

UPDATE telegram_nexus_tasks SET completed_at = updated_at WHERE status = 'done';
