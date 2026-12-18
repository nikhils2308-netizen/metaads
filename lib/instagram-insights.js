import { getConnectedInstagram } from "./instagram-connect.js";
import { igGet, isPermissionError, metaVersion } from "../functions/api/instagram/_shared.js";
import { INSIGHTS_NOTE } from "./instagram-media.js";

const CACHE_MS = 30 * 60 * 1000;
const NETWORK = "instagram_login";
const ENTITY_TYPE = "account_insights";
// D1 rejects undefined in .bind(); store missing values as NULL.
const nul = (value) => (value === undefined ? null : value);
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
    return { ok: true, values: result };
  } catch (error) {
    if (isPermissionError(error)) return { ok: false, permission: true };
    const result = {};
    await Promise.all(names.map(async (name) => {
      try {
        const data = await igGet(version, `${encodeURIComponent(igUserId)}/insights`, { ...params, metric: name });
        result[name] = valueOf((data.data || [])[0]);
      } catch { result[name] = null; }
    }));
    return { ok: true, values: result };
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
    .bind(...[row.snapshotDate, NETWORK, ENTITY_TYPE, row.igUserId, row.last28?.views, row.last28?.reach,
      row.last28?.profileViews, row.followerCount, JSON.stringify({ last7: row.last7, last28: row.last28, available: row.available }), row.fetchedAt].map(nul));
}

function availability(available) {
  const note = available ? "" : INSIGHTS_NOTE;
  return { insightsAvailable: available, insightsNote: note, available, note };
}

function rowToInsights(row) {
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { /* ignore malformed cache rows */ }
  const available = metadata.available !== false;
  return {
    followerCount: row.follower_count, last7: metadata.last7 || {}, last28: metadata.last28 || {},
    ...availability(available), fetchedAt: row.fetched_at,
  };
}

export async function getInstagramAccountInsights(env, { force = false, account = "" } = {}) {
  if (!env.DB) throw new Error("D1 binding is missing");
  const connected = await getConnectedInstagram(env.DB, env, account || undefined);
  if (!connected) throw new Error("Connect Instagram before loading insights");
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const snapshotDate = new Date().toISOString().slice(0, 10);
  const cachedRow = await env.DB.prepare(`SELECT * FROM meta_analytics_daily WHERE network = ? AND entity_type = ? AND entity_id = ? AND snapshot_date = ? LIMIT 1`)
    .bind(NETWORK, ENTITY_TYPE, connected.igUserId, snapshotDate).first();
  if (!force && cachedRow && Date.now() - (cachedRow.fetched_at || 0) < CACHE_MS) {
    return { igUserId: connected.igUserId, username: connected.username, ...rowToInsights(cachedRow), cached: true };
  }
  const profile = await igGet(version, connected.igUserId, { fields: "followers_count", access_token: connected.token }).catch(() => ({}));
  const result7 = await windowMetrics(version, connected.igUserId, connected.token, 7);
  const available = result7.ok;
  const result28 = available ? await windowMetrics(version, connected.igUserId, connected.token, 28) : { ok: false };
  const fetchedAt = Date.now();
  const record = {
    snapshotDate, igUserId: connected.igUserId, followerCount: num(profile?.followers_count),
    last7: available ? toWindow(result7.values) : {}, last28: available && result28.ok ? toWindow(result28.values) : {},
    available, fetchedAt,
  };
  await env.DB.batch([snapshotStatement(env.DB, record)]);
  return { igUserId: connected.igUserId, username: connected.username, followerCount: record.followerCount, last7: record.last7, last28: record.last28, ...availability(available), fetchedAt, cached: false };
}
