CREATE TABLE IF NOT EXISTS ad_copies (
  id TEXT PRIMARY KEY,
  created_by TEXT NOT NULL DEFAULT '',
  post_id TEXT NOT NULL DEFAULT '',
  post_caption TEXT NOT NULL DEFAULT '',
  exam TEXT NOT NULL DEFAULT '',
  institute_name TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  offer TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  include_real_results INTEGER NOT NULL DEFAULT 0,
  real_results_text TEXT NOT NULL DEFAULT '',
  generator TEXT NOT NULL DEFAULT '',
  copy_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ad_copies_created ON ad_copies(created_at DESC);
