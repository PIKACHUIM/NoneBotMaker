CREATE TABLE IF NOT EXISTS chat_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  account_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS chat_jobs_due
  ON chat_jobs (status, due_at);

CREATE INDEX IF NOT EXISTS chat_jobs_scope
  ON chat_jobs (kind, account_id, group_id, status);
