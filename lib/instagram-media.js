import { getConnectedInstagram } from "./instagram-connect.js";
import { igGet, igList, metaVersion } from "../functions/api/instagram/_shared.js";

const CACHE_MS = 30 * 60 * 1000;
const NETWORK = "instagram_login";
const clean = (value, limit = 500) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
const valueOf = (row) => (Array.isArray(row?.values) && row.values.length ? num(row.values.at(-1).value) : num(row?.total_value?.value ?? row?.total_value));

async function mediaInsights(version, mediaId, token) {
  const names = ["views", "reach", "likes", "comments", "saved", "shares"];
  try {
    const data = await igGet(version, `${encodeURIComponent(mediaId)}/insights`, { metric: names.join(","), access_token: token });
    const result = {};
    for (const name of names) result[name] = valueOf((data.data || []).find((item) => item.name === name));
    return result;
  } catch {
    const result = {};
    await Promise.all(names.map(async (name) => {
      try {
        const data = await igGet(version, `${encodeURIComponent(mediaId)}/insights`, { metric: name, access_token: token });
        result[name] = valueOf((data.data || [])[0]);
      } catch { result[name] = null; }
    }));
    return result;
  }
}

function snapshotStatement(db, row) {
  return db.prepare(`INSERT INTO meta_analytics_daily
      (snapshot_date, network, entity_type, entity_id, name, published_at, permalink, thumbnail_url,
       views, total_views, reach, likes, comments, saved, shares, profile_views, follower_count, metadata_json, fetched_at)
    VALUES (?, ?, 'media', ?, ?, ?, ?, '', ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
    ON CONFLICT(snapshot_date, network, entity_type, entity_id) DO UPDATE SET
      name=excluded.name, published_at=excluded.published_at, permalink=excluded.permalink,
      views=excluded.views, reach=excluded.reach, likes=excluded.likes, comments=excluded.comments,
      saved=excluded.saved, shares=excluded.shares, metadata_json=excluded.metadata_json, fetched_at=excluded.fetched_at`)
    .bind(row.snapshotDate, NETWORK, row.entityId, row.name, row.publishedAt, row.permalink,
      row.views, row.reach, row.likes, row.comments, row.saved, row.shares, JSON.stringify(row.metadata), row.fetchedAt);
}

function rowToMedia(row) {
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { /* ignore malformed cache rows */ }
  return {
    id: row.entity_id, caption: row.name, media_type: metadata.mediaType || "",
    permalink: row.permalink, timestamp: row.published_at ? new Date(row.published_at).toISOString() : null,
    like_count: row.likes, comments_count: row.comments,
    insights: { views: row.views, reach: row.reach, likes: row.likes, comments: row.comments, saved: row.saved, shares: row.shares },
  };
}

async function cachedMedia(db, snapshotDate) {
  const result = await db.prepare(`SELECT * FROM meta_analytics_daily WHERE network = ? AND entity_type = 'media' AND snapshot_date = ? ORDER BY published_at DESC`)
    .bind(NETWORK, snapshotDate).all();
  return result.results || [];
}

export async function getInstagramMedia(env, { force = false } = {}) {
  if (!env.DB) throw new Error("D1 binding is missing");
  const connected = await getConnectedInstagram(env.DB, env);
  if (!connected) throw new Error("Connect Instagram before loading media");
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const snapshotDate = new Date().toISOString().slice(0, 10);
  const cached = await cachedMedia(env.DB, snapshotDate);
  const freshest = Math.max(0, ...cached.map((row) => row.fetched_at || 0));
  if (!force && cached.length && Date.now() - freshest < CACHE_MS) {
    return { items: cached.map(rowToMedia), fetchedAt: freshest, cached: true };
  }
  const media = await igList(version, `${encodeURIComponent(connected.igUserId)}/media`, {
    fields: "id,caption,media_type,permalink,timestamp,like_count,comments_count", access_token: connected.token,
  }, 50);
  const fetchedAt = Date.now();
  const rows = [];
  for (const item of media) {
    const insight = await mediaInsights(version, item.id, connected.token);
    rows.push({
      snapshotDate, entityId: clean(item.id, 160), name: clean(item.caption || "", 2000),
      publishedAt: Date.parse(item.timestamp || "") || 0, permalink: clean(item.permalink, 1200),
      views: insight.views, reach: insight.reach, likes: insight.likes ?? num(item.like_count),
      comments: insight.comments ?? num(item.comments_count), saved: insight.saved, shares: insight.shares,
      metadata: { mediaType: clean(item.media_type, 50) }, fetchedAt,
    });
  }
  for (let i = 0; i < rows.length; i += 50) await env.DB.batch(rows.slice(i, i + 50).map((row) => snapshotStatement(env.DB, row)));
  const refreshed = rows.length ? await cachedMedia(env.DB, snapshotDate) : [];
  return { items: refreshed.map(rowToMedia), fetchedAt, cached: false };
}
