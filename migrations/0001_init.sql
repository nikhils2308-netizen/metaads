PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  course TEXT NOT NULL DEFAULT '',
  exam TEXT NOT NULL DEFAULT '',
  class_stage TEXT NOT NULL DEFAULT '',
  exam_year TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'new',
  score INTEGER NOT NULL DEFAULT 0,
  fee_json TEXT NOT NULL DEFAULT '{}',
  intent_json TEXT NOT NULL DEFAULT '{}',
  lang TEXT NOT NULL DEFAULT 'en',
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_in INTEGER NOT NULL DEFAULT 0,
  last_out INTEGER NOT NULL DEFAULT 0,
  counsel_at INTEGER,
  first_reply_sec INTEGER,
  lost_reason TEXT NOT NULL DEFAULT '',
  lost_from TEXT,
  platform TEXT NOT NULL DEFAULT '',
  external_id TEXT,
  platform_user_id TEXT,
  platform_page_id TEXT,
  last_inbound_at INTEGER NOT NULL DEFAULT 0,
  ad_id TEXT NOT NULL DEFAULT '',
  form_id TEXT NOT NULL DEFAULT '',
  campaign TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE UNIQUE INDEX IF NOT EXISTS leads_platform_external_id
  ON leads(platform, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS leads_updated_id ON leads(updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_stage_updated ON leads(stage, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_source_updated ON leads(source, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_created_id ON leads(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_last_in ON leads(last_in DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_platform_inbound ON leads(platform, last_inbound_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  platform_message_id TEXT UNIQUE,
  dir TEXT NOT NULL CHECK (dir IN ('in', 'out')),
  text TEXT NOT NULL,
  by TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'logged',
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS messages_lead_at ON messages(lead_id, at DESC, id DESC);

CREATE TABLE IF NOT EXISTS followup_log (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  followup_key TEXT NOT NULL,
  status TEXT NOT NULL,
  at INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS followup_log_lead_key_at ON followup_log(lead_id, followup_key, at DESC);
CREATE INDEX IF NOT EXISTS followup_log_lead_at ON followup_log(lead_id, at DESC);
