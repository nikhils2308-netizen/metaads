ALTER TABLE meta_ads_insights ADD COLUMN post_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS meta_ads_campaign_lookup ON meta_ads_insights(range_days, level, campaign_id, entity_id);
CREATE INDEX IF NOT EXISTS meta_ads_adset_lookup ON meta_ads_insights(range_days, level, adset_id, entity_id);
CREATE INDEX IF NOT EXISTS meta_ads_ad_lookup ON meta_ads_insights(range_days, level, ad_id, entity_id);
