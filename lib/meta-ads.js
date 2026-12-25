import { getMetaConnection, persistMetaConnection } from "./meta-connect.js";
import { getAdsConnection, getAdsSource, saveAdsConnection } from "./meta-ad-accounts.js";
import { graphList, metaVersion, pauseForRateLimit } from "../functions/api/meta/_shared.js";

const clean = (value, limit = 300) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
const finite = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const LEAD_ACTIONS = new Set(["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "onsite_web_lead", "onsite_conversion.lead"]);

function actionValue(actions) {
  for (const item of Array.isArray(actions) ? actions : []) if (LEAD_ACTIONS.has(String(item.action_type).toLowerCase())) return finite(item.value);
  return 0;
}

async function graphBatch(version, token, requests) {
  const params = new URLSearchParams({ access_token: token, batch: JSON.stringify(requests.map((request) => ({ method: "GET", relative_url: request }))) });
  const response = await fetch("https://graph.facebook.com/", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: params });
  await pauseForRateLimit(response);
  const data = await response.json().catch(() => []);
  if (!response.ok || !Array.isArray(data)) throw new Error("Meta could not load ad creative links");
  return data.map((item) => {
    try {
      const body = JSON.parse(item.body || "{}");
      return Number(item.code) >= 200 && Number(item.code) < 300 && !body.error ? body : null;
    } catch { return null; }
  });
}

async function fetchPostLinks(version, token, rows) {
  const ids = [...new Set(rows.map((row) => String(row.ad_id || "")).filter(Boolean))].slice(0, 500);
  const links = new Map();
  for (let offset = 0; offset < ids.length; offset += 20) {
    const group = ids.slice(offset, offset + 20);
    const responses = await graphBatch(version, token, group.map((id) => `${version}/${encodeURIComponent(id)}?fields=${encodeURIComponent("creative{effective_object_story_id,object_story_id}")}`));
    group.forEach((id, index) => {
      const creative = responses[index]?.creative;
      const postId = clean(creative?.effective_object_story_id || creative?.object_story_id, 160);
      if (postId) links.set(id, postId);
    });
  }
  return links;
}

const COLUMNS = {
  range_days: "rangeDays", level: "level", entity_id: "entityId", campaign_id: "campaignId", campaign_name: "campaignName", adset_id: "adsetId",
  adset_name: "adsetName", ad_id: "adId", ad_name: "adName", spend: "spend", impressions: "impressions", reach: "reach", clicks: "clicks", ctr: "ctr",
  leads: "leads", cost_per_lead: "costPerLead", fetched_at: "fetchedAt", post_id: "postId",
};
// One statement for many rows keeps a large account inside D1's per-request limit.
const insightStatement = (db, rows) => db.prepare(`INSERT OR REPLACE INTO meta_ads_insights (${Object.keys(COLUMNS).join(", ")})
  SELECT ${Object.values(COLUMNS).map((key) => `json_extract(value, '$.${key}')`).join(", ")} FROM json_each(?)`).bind(JSON.stringify(rows));

export async function syncMetaAds(env) {
  if (!env.DB) throw new Error("Meta Ads D1 binding is missing");
  const source = await getAdsSource(env);
  if (!source?.token) throw new Error("Connect an ad account first");
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const fetchedAt = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const rows = [];
  for (const rangeDays of [7, 30, 90]) {
    const since = new Date(fetchedAt - (rangeDays - 1) * 86400000).toISOString().slice(0, 10);
    const timeRange = JSON.stringify({ since, until: today });
    for (const level of ["campaign", "adset", "ad"]) {
      const data = await graphList(version, `${encodeURIComponent(source.account.id)}/insights`, {
        level,
        fields: "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,clicks,ctr,actions,cost_per_action_type",
        time_range: timeRange, sort: "spend_descending", limit: 100, access_token: source.token,
      }, 500);
      for (const item of data) {
        const entityId = clean(level === "campaign" ? item.campaign_id : level === "adset" ? item.adset_id : item.ad_id, 160);
        if (!entityId) continue;
        const spend = finite(item.spend), leads = actionValue(item.actions);
        const reportedCpl = (Array.isArray(item.cost_per_action_type) ? item.cost_per_action_type : []).find((action) => LEAD_ACTIONS.has(String(action.action_type).toLowerCase()));
        rows.push({
          rangeDays, level, entityId, campaignId: clean(item.campaign_id, 160), campaignName: clean(item.campaign_name, 300),
          adsetId: clean(item.adset_id, 160), adsetName: clean(item.adset_name, 300), adId: clean(item.ad_id, 160), adName: clean(item.ad_name, 300),
          spend, impressions: Math.round(finite(item.impressions)), reach: Math.round(finite(item.reach)), clicks: Math.round(finite(item.clicks)),
          ctr: finite(item.ctr), leads, costPerLead: finite(reportedCpl?.value) || (leads ? spend / leads : 0),
          fetchedAt, postId: "",
        });
      }
    }
  }
  const adLevel = rows.filter((row) => row.level === "ad");
  let postLinks = new Map();
  try { postLinks = await fetchPostLinks(version, source.token, adLevel); } catch { /* Creative/post links are optional; retain Ads Insights if Meta restricts them. */ }
  for (const row of adLevel) row.postId = postLinks.get(row.adId) || "";
  const work = [];
  for (let offset = 0; offset < rows.length; offset += 200) work.push(insightStatement(env.DB, rows.slice(offset, offset + 200)));
  // Ads that no longer report anything for a period must not linger.
  work.push(env.DB.prepare("DELETE FROM meta_ads_insights WHERE fetched_at < ?").bind(fetchedAt));
  await env.DB.batch(work);
  if (source.kind === "instagram") {
    await saveAdsConnection(env.DB, { ...(await getAdsConnection(env.DB)), lastSyncAt: fetchedAt });
    return { fetchedAt, rows: rows.length };
  }
  const connection = await getMetaConnection(env.DB);
  if (connection) {
    connection.lastAdsSyncAt = fetchedAt;
    await persistMetaConnection(env.DB, connection);
  }
  return { fetchedAt, rows: rows.length };
}
