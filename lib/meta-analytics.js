import { getMetaConnection, getSelectedMeta, persistMetaConnection } from "./meta-connect.js";
import { graphGet, graphList, metaVersion, safeMetaError } from "../functions/api/meta/_shared.js";
import { pauseForRateLimit } from "../functions/api/meta/_shared.js";

const num = (value) => {
  const parsed = typeof value === "object" && value !== null ? Number(value.value) : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const clean = (value, limit = 500) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
const utcDate = (timestamp) => {
  const parsed = new Date(Number(timestamp) || Date.now());
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
};

function valuesByName(data, names) {
  const result = {};
  for (const name of names) {
    const row = (data.data || []).find((item) => item.name === name);
    const values = row?.values || [];
    result[name] = values.length ? num(values.at(-1).value) : num(row?.total_value);
  }
  return result;
}

async function metrics(version, id, token, names, period = "") {
  try {
    const data = await graphGet(version, `${encodeURIComponent(id)}/insights`, { metric: names.join(","), period: period || null, access_token: token });
    return valuesByName(data, names);
  } catch {
    const results = await Promise.all(names.map(async (name) => {
      try {
        const data = await graphGet(version, `${encodeURIComponent(id)}/insights`, { metric: name, period: period || null, access_token: token });
        return [name, valuesByName(data, [name])[name]];
      } catch { return [name, null]; }
    }));
    return Object.fromEntries(results);
  }
}

async function graphBatch(version, token, requests) {
  const params = new URLSearchParams();
  params.set("access_token", token);
  params.set("batch", JSON.stringify(requests.map((request) => ({ method: "GET", relative_url: request.relativeUrl }))));
  const response = await fetch("https://graph.facebook.com/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: params });
  await pauseForRateLimit(response);
  const data = await response.json().catch(() => []);
  if (!response.ok || !Array.isArray(data)) throw new Error("Meta Graph batch request failed");
  return data.map((entry) => {
    let body = {};
    try { body = JSON.parse(entry.body || "{}"); } catch { /* The per-request error is handled below. */ }
    return Number(entry.code) >= 200 && Number(entry.code) < 300 && !body.error ? { ok: true, body } : { ok: false, error: body.error || { message: `Meta Graph batch item returned ${entry.code}` } };
  });
}

function insightRelativeUrl(version, id, names, period) {
  const params = new URLSearchParams({ metric: names.join(",") });
  if (period) params.set("period", period);
  return `${version}/${encodeURIComponent(id)}/insights?${params}`;
}

async function batchInsights(version, token, entities, names, period = "") {
  const output = new Map();
  for (let offset = 0; offset < entities.length; offset += 20) {
    const group = entities.slice(offset, offset + 20);
    const responses = await graphBatch(version, token, group.map((entity) => ({ relativeUrl: insightRelativeUrl(version, entity.id, names, period) })));
    const failed = [];
    for (let index = 0; index < group.length; index++) {
      if (responses[index]?.ok) output.set(String(group[index].id), valuesByName(responses[index].body, names));
      else failed.push(group[index]);
    }
    if (failed.length) {
      const singleRequests = failed.flatMap((entity) => names.map((name) => ({ entity, name, relativeUrl: insightRelativeUrl(version, entity.id, [name], period) })));
      for (let batchOffset = 0; batchOffset < singleRequests.length; batchOffset += 20) {
        const batch = singleRequests.slice(batchOffset, batchOffset + 20);
        const singleResponses = await graphBatch(version, token, batch);
        batch.forEach((request, index) => {
          const current = output.get(String(request.entity.id)) || Object.fromEntries(names.map((name) => [name, null]));
          current[request.name] = singleResponses[index]?.ok ? valuesByName(singleResponses[index].body, [request.name])[request.name] : null;
          output.set(String(request.entity.id), current);
        });
      }
    }
  }
  return output;
}

async function batchPostReactions(version, token, posts) {
  const output = new Map();
  for (let offset = 0; offset < posts.length; offset += 20) {
    const group = posts.slice(offset, offset + 20);
    const responses = await graphBatch(version, token, group.map((post) => ({ relativeUrl: `${version}/${encodeURIComponent(post.id)}?fields=${encodeURIComponent("reactions.limit(0).summary(true)")}` })));
    group.forEach((post, index) => output.set(String(post.id), responses[index]?.ok ? num(responses[index].body?.reactions?.summary?.total_count) : null));
  }
  return output;
}

function snapshotStatement(db, snapshot) {
  return db.prepare(`INSERT INTO meta_analytics_daily
    (snapshot_date, network, entity_type, entity_id, name, published_at, permalink, thumbnail_url,
     views, total_views, reach, likes, comments, saved, shares, profile_views, follower_count, metadata_json, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(snapshot_date, network, entity_type, entity_id) DO UPDATE SET
      name=excluded.name, published_at=excluded.published_at, permalink=excluded.permalink,
      thumbnail_url=excluded.thumbnail_url, views=excluded.views, total_views=excluded.total_views,
      reach=excluded.reach, likes=excluded.likes, comments=excluded.comments, saved=excluded.saved,
      shares=excluded.shares, profile_views=excluded.profile_views, follower_count=excluded.follower_count,
      metadata_json=excluded.metadata_json, fetched_at=excluded.fetched_at`)
    .bind(snapshot.snapshotDate, snapshot.network, snapshot.entityType, snapshot.entityId, snapshot.name,
      snapshot.publishedAt, snapshot.permalink, snapshot.thumbnailUrl, snapshot.views, snapshot.totalViews,
      snapshot.reach, snapshot.likes, snapshot.comments, snapshot.saved, snapshot.shares,
      snapshot.profileViews, snapshot.followerCount, JSON.stringify(snapshot.metadata || {}), snapshot.fetchedAt);
}

export async function syncMetaAnalytics(env) {
  if (!env.DB) throw new Error("Meta analytics D1 binding is missing");
  const selected = await getSelectedMeta(env.DB, env);
  if (!selected?.pageToken) throw new Error("Select a Meta Page before refreshing Analytics");
  if (!selected.selected.instagramId) throw new Error("Select the linked Instagram account before refreshing Analytics");
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const { pageToken } = selected;
  const snapshotDate = new Date().toISOString().slice(0, 10);
  const fetchedAt = Date.now();
  const rows = [];

  const media = await graphList(version, `${encodeURIComponent(selected.selected.instagramId)}/media`, {
    fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
    limit: 50, access_token: pageToken,
  }, 50);
  const mediaInsights = await batchInsights(version, pageToken, media, ["views", "total_views", "reach", "likes", "comments", "saved", "shares"]);
  for (const item of media) {
    const insight = mediaInsights.get(String(item.id)) || {};
    rows.push({
      snapshotDate, network: "instagram", entityType: "media", entityId: clean(item.id, 160),
      name: clean(item.caption || item.media_type || "Instagram post", 500), publishedAt: Date.parse(item.timestamp || "") || 0,
      permalink: clean(item.permalink, 1200), thumbnailUrl: clean(item.thumbnail_url || item.media_url, 1200),
      views: insight.views, totalViews: insight.total_views, reach: insight.reach,
      likes: insight.likes ?? num(item.like_count), comments: insight.comments ?? num(item.comments_count), saved: insight.saved, shares: insight.shares,
      profileViews: null, followerCount: null, metadata: { mediaType: clean(item.media_type, 50) }, fetchedAt,
    });
  }

  const accountMetrics = await metrics(version, selected.selected.instagramId, pageToken, ["views", "reach", "profile_views", "follower_count"], "day");
  rows.push({
    snapshotDate, network: "instagram", entityType: "account", entityId: selected.selected.instagramId,
    name: "Instagram account", publishedAt: 0, permalink: "", thumbnailUrl: "", views: accountMetrics.views,
    totalViews: null, reach: accountMetrics.reach, likes: null, comments: null, saved: null, shares: null,
    profileViews: accountMetrics.profile_views, followerCount: accountMetrics.follower_count,
    metadata: {}, fetchedAt,
  });

  const posts = await graphList(version, `${encodeURIComponent(selected.page.id)}/posts`, {
    fields: "id,message,created_time,permalink_url,full_picture",
    since: Math.floor((fetchedAt - 90 * 86400000) / 1000), limit: 50, access_token: pageToken,
  }, 100);
  const [postInsights, postReactions] = await Promise.all([
    batchInsights(version, pageToken, posts, ["post_media_view", "post_total_media_view_unique"], "lifetime"),
    batchPostReactions(version, pageToken, posts),
  ]);
  for (const post of posts) {
    const insight = postInsights.get(String(post.id)) || {};
    rows.push({
      snapshotDate, network: "facebook", entityType: "post", entityId: clean(post.id, 160),
      name: clean(post.message || "Facebook post", 500), publishedAt: Date.parse(post.created_time || "") || 0,
      permalink: clean(post.permalink_url, 1200), thumbnailUrl: clean(post.full_picture, 1200),
      views: insight.post_media_view, totalViews: insight.post_total_media_view_unique, reach: null, likes: postReactions.get(String(post.id)) ?? null,
      comments: null, saved: null, shares: null, profileViews: null, followerCount: null, metadata: {}, fetchedAt,
    });
  }

  for (let i = 0; i < rows.length; i += 50) await env.DB.batch(rows.slice(i, i + 50).map((row) => snapshotStatement(env.DB, row)));
  const record = await getMetaConnection(env.DB);
  if (record) {
    record.lastAnalyticsSyncAt = fetchedAt;
    await persistMetaConnection(env.DB, record);
  }
  return { snapshotDate, instagramMedia: media.length, facebookPosts: posts.length, saved: rows.length };
}

export { safeMetaError };
