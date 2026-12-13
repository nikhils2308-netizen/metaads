CREATE TABLE IF NOT EXISTS ig_inbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  media_id TEXT NOT NULL DEFAULT '',
  conversation_id TEXT NOT NULL DEFAULT '',
  from_id TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  lead_id TEXT,
  replied_at INTEGER
);
CREATE INDEX IF NOT EXISTS ig_inbox_lead ON ig_inbox(lead_id, created_at);
CREATE INDEX IF NOT EXISTS ig_inbox_from ON ig_inbox(from_id, created_at DESC);
