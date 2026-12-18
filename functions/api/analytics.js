import { getSession, json } from "../../lib/verify.js";

const number = (value) => value != null && Number.isFinite(Number(value)) ? Number(value) : 0;
const metrics = ["likes", "comments"];

async function latestPerEntity(env, start, end) {
  const result = await env.DB.prepare(`WITH ranked AS (
    SELECT snapshot_date, network, entity_type, entity_id, name, published_at, permalink, thumbnail_url,
      likes, comments, metadata_json, fetched_at,
      ROW_NUMBER() OVER (PARTITION BY network, entity_type, entity_id ORDER BY snapshot_date DESC) AS rn
    FROM meta_analytics_daily WHERE snapshot_date >= ? AND snapshot_date < ? AND entity_type IN ('media','post')
  ) SELECT * FROM ranked WHERE rn = 1 ORDER BY entity_type, entity_id LIMIT 500`).bind(start, end).all();
  return result.results || [];
}

function aggregate(items) {
  return Object.fromEntries(metrics.map((metric) => [metric, items.reduce((total, row) => total + (row[metric] == null ? 0 : Number(row[metric]) || 0), 0)]));
}

function toPost(row) {
  let metadata = {};
  try { metadata = JSON.parse(row.metadata_json || "{}"); } catch { /* Ignore a damaged metadata cache. */ }
  return {
    date: row.snapshot_date, network: row.network, id: row.entity_id, name: row.name, publishedAt: row.published_at,
    permalink: row.permalink, thumbnailUrl: row.thumbnail_url,
    likes: row.likes == null ? null : Number(row.likes), comments: row.comments == null ? null : Number(row.comments), metadata,
    fetchedAt: row.fetched_at,
  };
}

export async function onRequestGet({ request, env }) {
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const days = Math.max(7, Math.min(90, Number(new URL(request.url).searchParams.get("days")) || 30));
  try {
    const nowDay = new Date().toISOString().slice(0, 10);
    const todayStart = new Date(`${nowDay}T00:00:00.000Z`);
    const endExclusive = new Date(todayStart.getTime() + 86400000).toISOString().slice(0, 10);
    const currentStart = new Date(todayStart.getTime() - (days - 1) * 86400000).toISOString().slice(0, 10);
    const previousStart = new Date(todayStart.getTime() - days * 86400000).toISOString().slice(0, 10);
    const [currentSnapshotRows, previousSnapshotRows] = await Promise.all([
      latestPerEntity(env, currentStart, endExclusive), latestPerEntity(env, previousStart, currentStart),
    ]);
    const seriesResult = await env.DB.prepare(`WITH daily AS (
        SELECT snapshot_date, network, entity_id, MAX(likes) AS likes, MAX(comments) AS comments
        FROM meta_analytics_daily
        WHERE snapshot_date >= ? AND snapshot_date < ? AND entity_type IN ('media','post')
        GROUP BY snapshot_date, network, entity_id
      ) SELECT snapshot_date, SUM(COALESCE(likes, 0)) AS likes, SUM(COALESCE(comments, 0)) AS comments
        FROM daily GROUP BY snapshot_date ORDER BY snapshot_date`).bind(currentStart, endExclusive).all();
    const periodStartMs = Date.parse(`${currentStart}T00:00:00.000Z`);
    const previousStartMs = Date.parse(`${previousStart}T00:00:00.000Z`);
    const posts = currentSnapshotRows.filter((row) => Number(row.published_at) >= periodStartMs).map(toPost);
    const previousPosts = previousSnapshotRows.filter((row) => Number(row.published_at) >= previousStartMs && Number(row.published_at) < periodStartMs).map(toPost);
    const current = aggregate(posts), previous = aggregate(previousPosts);
    current.posts = posts.length;
    previous.posts = previousPosts.length;
    const ids = posts.map((post) => post.id).filter((id) => /^\d{5,30}(?:_\d{5,30})?$/.test(id)).slice(0, 100);
    const leadsByAd = {};
    if (ids.length) {
      const direct = await env.DB.prepare(`SELECT ad_id, COUNT(*) AS leads FROM leads
        WHERE ad_id IN (${ids.map(() => "?").join(",")}) GROUP BY ad_id`).bind(...ids).all();
      for (const item of direct.results || []) leadsByAd[item.ad_id] = Number(item.leads) || 0;
      const linked = await env.DB.prepare(`SELECT a.post_id, COUNT(l.id) AS leads FROM meta_ads_insights AS a
        LEFT JOIN leads AS l ON l.ad_id = a.ad_id
        WHERE a.range_days = 90 AND a.level = 'ad' AND a.post_id IN (${ids.map(() => "?").join(",")})
        GROUP BY a.post_id`).bind(...ids).all();
      for (const item of linked.results || []) leadsByAd[item.post_id] = Math.max(leadsByAd[item.post_id] || 0, Number(item.leads) || 0);
    }
    for (const post of posts) post.leads = leadsByAd[post.id] || 0;
    return json(200, {
      days, current, previous,
      change: Object.fromEntries(metrics.map((metric) => [metric, previous[metric] ? (current[metric] - previous[metric]) / previous[metric] * 100 : null])),
      coverage: {
        dailySnapshots: (seriesResult.results || []).length,
        postsWithSnapshots: posts.length,
        postsPublishedInPeriod: current.posts,
        platforms: [...new Set(posts.map((post) => post.network))],
        historyStartsOn: (await env.DB.prepare("SELECT MIN(snapshot_date) AS date FROM meta_analytics_daily WHERE entity_type IN ('media','post')").first())?.date || null,
      },
      series: (seriesResult.results || []).map((row) => ({ date: row.snapshot_date, likes: number(row.likes), comments: number(row.comments) })),
      posts,
      fetchedAt: [...currentSnapshotRows, ...previousSnapshotRows].reduce((latest, row) => Math.max(latest, Number(row.fetched_at) || 0), 0) || null,
    });
  } catch (error) {
    return json(500, { error: String(error?.message || "Could not load Analytics snapshots").slice(0, 240) });
  }
}
