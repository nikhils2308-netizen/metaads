import { scoped } from "../../lib/workspace.js";
import { getMetaConnection } from "../../lib/meta-connect.js";
import { getAdsConnection } from "../../lib/meta-ad-accounts.js";
import { getSession, json } from "../../lib/verify.js";

const safeDays = (value) => [7, 30, 90].includes(Number(value)) ? Number(value) : 7;

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const query = new URL(request.url).searchParams;
  const days = safeDays(query.get("days"));
  const level = ["campaign", "adset", "ad"].includes(query.get("level")) ? query.get("level") : "ad";
  try {
    const [selectedRows, crmRows, connection, shared] = await Promise.all([
      env.DB.prepare(`SELECT * FROM meta_ads_insights WHERE range_days = ? AND level = ?
        ORDER BY spend DESC, entity_id LIMIT 500`).bind(days, level).all(),
      env.DB.prepare(`SELECT m.ad_id, m.adset_id, m.campaign_id, COUNT(l.id) AS leads,
        SUM(CASE WHEN l.stage IN ('admitted','paid') THEN 1 ELSE 0 END) AS customers
        FROM meta_ads_insights AS m LEFT JOIN leads AS l ON l.ad_id = m.ad_id
        WHERE m.range_days = ? AND m.level = 'ad' AND m.ad_id <> ''
        GROUP BY m.ad_id, m.adset_id, m.campaign_id LIMIT 500`).bind(days).all(),
      getMetaConnection(env.DB),
      getAdsConnection(env.DB),
    ]);
    const byAd = new Map(), byAdset = new Map(), byCampaign = new Map();
    for (const item of crmRows.results || []) {
      const values = { leads: Number(item.leads) || 0, customers: Number(item.customers) || 0 };
      byAd.set(item.ad_id, values);
      const add = (map, key) => {
        if (!key) return;
        const item = map.get(key) || { leads: 0, customers: 0 };
        item.leads += values.leads; item.customers += values.customers; map.set(key, item);
      };
      add(byAdset, item.adset_id); add(byCampaign, item.campaign_id);
    }
    const chosen = shared.accounts.find((item) => item.id === shared.selectedId);
    const accountId = String(chosen?.number || connection?.selected?.adAccountNumber || "").replace(/\D/g, "").slice(0, 32);
    const rows = (selectedRows.results || []).map((row) => {
      const crm = level === "ad" ? byAd.get(row.ad_id) : level === "adset" ? byAdset.get(row.adset_id) : byCampaign.get(row.campaign_id);
      const leads = crm?.leads || 0, customers = crm?.customers || 0;
      const campaignLink = accountId && row.campaign_id
        ? `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${accountId}&selected_campaign_ids=${encodeURIComponent(row.campaign_id)}` : "";
      return {
        level, id: row.entity_id, campaignId: row.campaign_id, campaignName: row.campaign_name,
        adsetId: row.adset_id, adsetName: row.adset_name, adId: row.ad_id, adName: row.ad_name,
        spend: Number(row.spend) || 0, impressions: Number(row.impressions) || 0, reach: Number(row.reach) || 0,
        clicks: Number(row.clicks) || 0, ctr: Number(row.ctr) || 0, platformLeads: Number(row.leads) || 0,
        costPerLead: Number(row.cost_per_lead) || (Number(row.leads) ? Number(row.spend) / Number(row.leads) : 0),
        leads, customers, conversion: leads ? customers / leads * 100 : 0,
        costPerCustomer: customers ? (Number(row.spend) || 0) / customers : 0,
        postId: row.post_id || "", fetchedAt: Number(row.fetched_at) || 0, campaignLink,
      };
    });
    const adRows = (crmRows.results || []).map((item) => {
      const insight = (selectedRows.results || []).find((row) => row.level === "ad" && row.ad_id === item.ad_id);
      return insight ? { ...item, costPerLead: Number(insight.cost_per_lead) || (Number(insight.leads) ? Number(insight.spend) / Number(insight.leads) : 0), costPerCustomer: Number(item.customers) ? Number(insight.spend) / Number(item.customers) : 0 } : null;
    }).filter(Boolean).filter((row) => Number(row.leads) > 0);
    adRows.sort((a, b) => a.costPerLead - b.costPerLead);
    return json(200, { days, level, rows, currency: chosen?.currency || connection?.selected?.adAccountCurrency || "", bestAdId: adRows[0]?.ad_id || "", worstAdId: adRows.at(-1)?.ad_id || "", fetchedAt: rows[0]?.fetchedAt || shared.lastSyncAt || null });
  } catch (error) { return json(500, { error: String(error?.message || "Could not load Ads Insights").slice(0, 240) }); }
}
