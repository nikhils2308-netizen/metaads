import { getSession, json } from "../../../lib/verify.js";
import { getConnectedInstagram } from "../../../lib/instagram-connect.js";
import { getSettings, saveSettings } from "../../../lib/leads.js";
import { igGet, isPermissionError, metaVersion } from "./_shared.js";
import { buildPostHeatmap, combineHeatmap, normalizedFollowerCurve, topSlots } from "../../../lib/instagram-best-time.js";

const CACHE_MS = 12 * 60 * 60 * 1000;

async function latestPosts(db) {
  const result = await db.prepare(`WITH ranked AS (
      SELECT entity_id, published_at, reach,
        ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY snapshot_date DESC) AS rn
      FROM meta_analytics_daily WHERE network = 'instagram_login' AND entity_type = 'media'
    ) SELECT entity_id, published_at, reach FROM ranked WHERE rn = 1`).all();
  return (result.results || []).map((row) => ({
    timestamp: row.published_at ? new Date(row.published_at).toISOString() : null, reach: row.reach,
  }));
}

export async function onRequestGet({ request, env }) {
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const force = new URL(request.url).searchParams.get("refresh") === "1";
  if (!force) {
    const cached = await getSettings(env.DB, "instagram_best_time").catch(() => null);
    if (cached?.fetchedAt && Date.now() - cached.fetchedAt < CACHE_MS) return json(200, cached);
  }

  const connected = await getConnectedInstagram(env.DB, env);
  if (!connected) return json(200, { connected: false, heatmap: [], bestTimes: [], usedFollowerData: false, note: "", fetchedAt: Date.now() });

  const posts = await latestPosts(env.DB);
  const reachHeatmap = buildPostHeatmap(posts);

  let followerCurve = null;
  const version = metaVersion(env);
  if (/^v\d+\.\d+$/.test(version)) {
    try {
      const data = await igGet(version, `${encodeURIComponent(connected.igUserId)}/insights`, {
        metric: "online_followers", period: "lifetime", access_token: connected.token,
      });
      const valueObj = data?.data?.[0]?.values?.[0]?.value;
      followerCurve = normalizedFollowerCurve(valueObj);
    } catch (error) {
      if (!isPermissionError(error)) followerCurve = null;
    }
  }

  const usedFollowerData = !!followerCurve;
  const heatmap = usedFollowerData ? combineHeatmap(reachHeatmap, followerCurve) : reachHeatmap;
  const bestTimes = topSlots(heatmap, 3);
  let note = usedFollowerData ? "" : "Not enough followers yet — using your post history instead.";
  if (!bestTimes.length) note = note || "Not enough post history yet to suggest times.";

  const result = { connected: true, heatmap, bestTimes, usedFollowerData, note, fetchedAt: Date.now() };
  await saveSettings(env.DB, "instagram_best_time", result).catch(() => {});
  return json(200, result);
}
