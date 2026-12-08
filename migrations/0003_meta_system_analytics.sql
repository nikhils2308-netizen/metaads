ALTER TABLE leads ADD COLUMN adset_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS leads_ad_id_created ON leads(ad_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_adset_id_created ON leads(adset_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS activity_log (
  id TEXT PRIMARY KEY,
  actor_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  asset_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_log_created ON activity_log(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS meta_analytics_daily (
  snapshot_date TEXT NOT NULL,
  network TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  published_at INTEGER NOT NULL DEFAULT 0,
  permalink TEXT NOT NULL DEFAULT '',
  thumbnail_url TEXT NOT NULL DEFAULT '',
  views REAL,
  total_views REAL,
  reach REAL,
  likes REAL,
  comments REAL,
  saved REAL,
  shares REAL,
  profile_views REAL,
  follower_count REAL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (snapshot_date, network, entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS meta_analytics_daily_type_date ON meta_analytics_daily(network, entity_type, snapshot_date DESC, entity_id);

CREATE TABLE IF NOT EXISTS meta_ads_insights (
  range_days INTEGER NOT NULL,
  level TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL DEFAULT '',
  campaign_name TEXT NOT NULL DEFAULT '',
  adset_id TEXT NOT NULL DEFAULT '',
  adset_name TEXT NOT NULL DEFAULT '',
  ad_id TEXT NOT NULL DEFAULT '',
  ad_name TEXT NOT NULL DEFAULT '',
  spend REAL NOT NULL DEFAULT 0,
  impressions INTEGER NOT NULL DEFAULT 0,
  reach INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  ctr REAL NOT NULL DEFAULT 0,
  leads REAL NOT NULL DEFAULT 0,
  cost_per_lead REAL NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (range_days, level, entity_id)
);
CREATE INDEX IF NOT EXISTS meta_ads_insights_rank ON meta_ads_insights(range_days, level, spend DESC, entity_id);
