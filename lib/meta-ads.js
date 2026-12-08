import { getMetaConnection, getSelectedMeta, persistMetaConnection } from "./meta-connect.js";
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

function insightStatement(db, row) {
  return db.prepare(`INSERT INTO meta_ads_insights
    (range_days, level, entity_id, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name,
     spend, impressions, reach, clicks, ctr, leads, cost_per_lead, fetched_at, post_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(range_days, level, entity_id) DO UPDATE SET
      campaign_id=excluded.campaign_id, campaign_name=excluded.campaign_name, adset_id=excluded.adset_id,
      adset_name=excluded.adset_name, ad_id=excluded.ad_id, ad_name=excluded.ad_name, spend=excluded.spend,
      impressions=excluded.impressions, reach=excluded.reach, clicks=excluded.clicks, ctr=excluded.ctr,
      leads=excluded.leads, cost_per_lead=excluded.cost_per_lead, fetched_at=excluded.fetched_at, post_id=excluded.post_id`)
    .bind(row.rangeDays, row.level, row.entityId, row.campaignId, row.campaignName, row.adsetId, row.adsetName,
      row.adId, row.adName, row.spend, row.impressions, row.reach, row.clicks, row.ctr, row.leads, row.costPerLead,
      row.fetchedAt, row.postId);
}

export async function syncMetaAds(env) {
  if (!env.DB) throw new Error("Meta Ads D1 binding is missing");
  if (!env.META_SYSTEM_TOKEN) throw new Error("META_SYSTEM_TOKEN is not configured");
  const selected = await getSelectedMeta(env.DB, env);
  if (!selected?.selected.adAccountId) throw new Error("Select an ad account on Connect Meta before refreshing Ads");
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const fetchedAt = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const rows = [];
  for (const rangeDays of [7, 30, 90]) {
    const since = new Date(fetchedAt - (rangeDays - 1) * 86400000).toISOString().slice(0, 10);
    const timeRange = JSON.stringify({ since, until: today });
    for (const level of ["campaign", "adset", "ad"]) {
      const data = await graphList(version, `${encodeURIComponent(selected.selected.adAccountId)}/insights`, {
        level,
        fields: "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,clicks,ctr,actions,cost_per_action_type",
        time_range: timeRange, sort: "spend_descending", limit: 100, access_token: env.META_SYSTEM_TOKEN,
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
  try { postLinks = await fetchPostLinks(version, env.META_SYSTEM_TOKEN, adLevel); } catch { /* Creative/post links are optional; retain Ads Insights if Meta restricts them. */ }
  for (const row of adLevel) row.postId = postLinks.get(row.adId) || "";
  for (let offset = 0; offset < rows.length; offset += 50) await env.DB.batch(rows.slice(offset, offset + 50).map((row) => insightStatement(env.DB, row)));
  const connection = await getMetaConnection(env.DB);
  if (connection) {
    connection.lastAdsSyncAt = fetchedAt;
    await persistMetaConnection(env.DB, connection);
  }
  return { fetchedAt, rows: rows.length };
}
