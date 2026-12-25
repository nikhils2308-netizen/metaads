import { scoped } from "../../lib/workspace.js";
import { getSession, json } from "../../lib/verify.js";

const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
// Per-post metrics keep "not available" (null) distinct from a real 0 so the UI can show "—".
const nullable = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));
const metrics = ["views", "reach", "likes", "comments", "saved", "shares", "profileViews", "followerCount"];

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const days = Math.max(7, Math.min(90, Number(new URL(request.url).searchParams.get("days")) || 30));
  try {
    const nowDay = new Date().toISOString().slice(0, 10);
    const currentStart = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const previousStart = new Date(Date.now() - days * 2 * 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const latestPerEntity = async (start, end) => {
      const result = await env.DB.prepare(`WITH ranked AS (
        SELECT snapshot_date, network, entity_type, entity_id, name, published_at, permalink, thumbnail_url,
          views, total_views, reach, likes, comments, saved, shares, profile_views, follower_count, metadata_json, fetched_at,
          ROW_NUMBER() OVER (PARTITION BY network, entity_type, entity_id ORDER BY snapshot_date DESC) AS rn
        FROM meta_analytics_daily WHERE snapshot_date >= ? AND snapshot_date < ?
      ) SELECT * FROM ranked WHERE rn = 1 ORDER BY entity_type, entity_id LIMIT 500`).bind(start, end).all();
      return result.results || [];
    };
    const [currentRows, previousRows, seriesResult] = await Promise.all([
      latestPerEntity(currentStart, tomorrow), latestPerEntity(previousStart, currentStart),
      env.DB.prepare(`SELECT snapshot_date, SUM(COALESCE(total_views, views, 0)) AS views
        FROM meta_analytics_daily WHERE snapshot_date >= ? AND snapshot_date < ? AND entity_type <> 'account'
        GROUP BY snapshot_date ORDER BY snapshot_date`).bind(currentStart, tomorrow).all(),
    ]);
    const aggregate = (items) => {
      const total = Object.fromEntries(metrics.map((metric) => [metric, 0]));
      for (const row of items) {
        if (row.entity_type === "account") {
          total.profileViews += number(row.profile_views);
          total.followerCount += number(row.follower_count);
          total.views += number(row.views);
          total.reach += number(row.reach);
          continue;
        }
        total.views += number(row.total_views ?? row.views);
        total.reach += number(row.reach ?? row.total_views);
        for (const metric of ["likes", "comments", "saved", "shares"]) total[metric] += number(row[metric]);
      }
      return total;
    };
    const current = aggregate(currentRows), previous = aggregate(previousRows);
    const posts = currentRows.filter((row) => row.entity_type === "media" || row.entity_type === "post").map((row) => ({
      date: row.snapshot_date, network: row.network, id: row.entity_id, name: row.name, publishedAt: row.published_at,
      permalink: row.permalink, thumbnailUrl: row.thumbnail_url, views: nullable(row.total_views ?? row.views),
      reach: nullable(row.reach ?? row.total_views), likes: nullable(row.likes), comments: nullable(row.comments),
      saved: nullable(row.saved), shares: nullable(row.shares), metadata: (() => { try { return JSON.parse(row.metadata_json || "{}"); } catch { return {}; } })(),
    }));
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
      followerGrowth: previous.followerCount ? current.followerCount - previous.followerCount : null,
      series: (seriesResult.results || []).filter((row) => row.snapshot_date <= nowDay).map((row) => ({ date: row.snapshot_date, views: number(row.views) })),
      posts,
      fetchedAt: [...currentRows, ...previousRows].reduce((latest, row) => Math.max(latest, Number(row.fetched_at) || 0), 0) || null,
    });
  } catch (error) {
    return json(500, { error: String(error?.message || "Could not load Analytics snapshots").slice(0, 240) });
  }
}
