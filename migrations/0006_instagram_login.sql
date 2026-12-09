CREATE TABLE IF NOT EXISTS instagram_accounts (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  ig_user_id TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL DEFAULT '',
  access_token_enc TEXT NOT NULL,
  token_expires_at INTEGER,
  connected_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS instagram_accounts_ig_user_id ON instagram_accounts(ig_user_id);
CREATE INDEX IF NOT EXISTS instagram_accounts_updated ON instagram_accounts(updated_at DESC);
