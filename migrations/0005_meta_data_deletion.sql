CREATE TABLE IF NOT EXISTS meta_deletion_requests (
  confirmation_code TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  completed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS meta_deletion_requests_requested ON meta_deletion_requests(requested_at DESC);
