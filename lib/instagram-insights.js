import { getConnectedInstagram } from "./instagram-connect.js";
import { igGet, metaVersion } from "../functions/api/instagram/_shared.js";

const CACHE_MS = 30 * 60 * 1000;
const NETWORK = "instagram_login";
const ENTITY_TYPE = "account_insights";
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
const valueOf = (row) => (Array.isArray(row?.values) && row.values.length ? num(row.values.at(-1).value) : num(row?.total_value?.value ?? row?.total_value));

async function windowMetrics(version, igUserId, token, days) {
  const names = ["reach", "views", "profile_views"];
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const until = Math.floor(Date.now() / 1000);
  const params = { metric_type: "total_value", period: "day", since, until, access_token: token };
  try {
    const data = await igGet(version, `${encodeURIComponent(igUserId)}/insights`, { ...params, metric: names.join(",") });
    const result = {};
    for (const name of names) result[name] = valueOf((data.data || []).find((item) => item.name === name));
    return result;
  } catch {
    const result = {};
    await Promise.all(names.map(async (name) => {
      try {
        const data = await igGet(version, `${encodeURIComponent(igUserId)}/insights`, { ...params, metric: name });
        result[name] = valueOf((data.data || [])[0]);
      } catch { result[name] = null; }
    }));
    return result;
  }
}

function toWindow(metrics) {
  return { reach: metrics.reach, views: metrics.views, profileViews: metrics.profile_views };
}

function snapshotStatement(db, row) {
  return db.prepare(`INSERT INTO meta_analytics_daily
      (snapshot_date, network, entity_type, entity_id, name, published_at, permalink, thumbnail_url,
       views, total_views, reach, likes, comments, saved, shares, profile_views, follower_count, metadata_json, fetched_at)
    VALUES (?, ?, ?, ?, 'Instagram account insights', 0, '', '', ?, NULL, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?)
    ON CONFLICT(snapshot_date, network, entity_type, entity_id) DO UPDATE SET
      views=excluded.views, reach=excluded.reach, profile_views=excluded.profile_views,
      follower_count=excluded.follower_count, metadata_json=excluded.metadata_json, fetched_at=excluded.fetched_at`)
    .bind(row.snapshotDate, NETWORK, ENTITY_TYPE, row.igUserId, row.last28.views, row.last28.reach,
      row.last28.profileViews, row.followerCount, JSON.stringify({ last7: row.last7, last28: row.last28 }), row.fetchedAt);
}

function rowToInsights(row) {
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { /* ignore malformed cache rows */ }
  return {
    followerCount: row.follower_count, last7: metadata.last7 || {}, last28: metadata.last28 || {}, fetchedAt: row.fetched_at,
  };
}

export async function getInstagramAccountInsights(env, { force = false } = {}) {
  if (!env.DB) throw new Error("D1 binding is missing");
  const connected = await getConnectedInstagram(env.DB, env);
  if (!connected) throw new Error("Connect Instagram before loading insights");
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const snapshotDate = new Date().toISOString().slice(0, 10);
  const cachedRow = await env.DB.prepare(`SELECT * FROM meta_analytics_daily WHERE network = ? AND entity_type = ? AND entity_id = ? AND snapshot_date = ? LIMIT 1`)
    .bind(NETWORK, ENTITY_TYPE, connected.igUserId, snapshotDate).first();
  if (!force && cachedRow && Date.now() - (cachedRow.fetched_at || 0) < CACHE_MS) {
    return { ...rowToInsights(cachedRow), cached: true };
  }
  const [metrics7, metrics28, profile] = await Promise.all([
    windowMetrics(version, connected.igUserId, connected.token, 7),
    windowMetrics(version, connected.igUserId, connected.token, 28),
    igGet(version, connected.igUserId, { fields: "followers_count", access_token: connected.token }).catch(() => ({})),
  ]);
  const fetchedAt = Date.now();
  const record = {
    snapshotDate, igUserId: connected.igUserId, followerCount: num(profile?.followers_count),
    last7: toWindow(metrics7), last28: toWindow(metrics28), fetchedAt,
  };
  await env.DB.batch([snapshotStatement(env.DB, record)]);
  return { followerCount: record.followerCount, last7: record.last7, last28: record.last28, fetchedAt, cached: false };
}
