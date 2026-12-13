import { clean, insertExternalLead } from "../functions/api/webhooks/_shared.js";
import { getSettings, saveSettings } from "../lib/leads.js";
import { getMetaConnection, getSelectedMeta, persistMetaConnection } from "../lib/meta-connect.js";
import { pauseForRateLimit } from "../functions/api/meta/_shared.js";
import { syncMetaAnalytics } from "../lib/meta-analytics.js";
import { syncMetaAds } from "../lib/meta-ads.js";
import { runInstagramSync } from "../lib/instagram-sync.js";

const GRAPH_HOST = "graph.facebook.com";
const OVERLAP_MS = 2 * 60 * 60 * 1000;
const MAX_LEADS_PER_RUN = 1000;

async function graphPage(url) {
  if (url.hostname !== GRAPH_HOST || url.protocol !== "https:") throw new Error("Unexpected Meta Graph pagination URL");
  const response = await fetch(url, { headers: { accept: "application/json" } });
  await pauseForRateLimit(response);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error("Meta Graph API request failed");
  return data;
}

function fieldsOf(lead) {
  const values = {};
  for (const field of Array.isArray(lead.field_data) ? lead.field_data : []) {
    const key = clean(field?.name, 100).toLowerCase();
    const value = Array.isArray(field?.values) ? clean(field.values[0], 500) : "";
    if (key && value) values[key] = value;
  }
  const name = values.full_name || [values.first_name, values.last_name].filter(Boolean).join(" ");
  const createdAt = Date.parse(lead.created_time || "");
  return {
    name: name || values.name || values.email || values.phone_number || "Meta enquiry",
    phone: values.phone_number || values.phone || "", email: (values.email || "").toLowerCase(),
    city: values.city || "", course: values.course || values.program || "", exam: values.exam || "",
    classStage: values.graduation_year || values.class || "", source: "Meta ad form", stage: "new", score: 0,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    ad_id: clean(lead.ad_id, 160), adset_id: clean(lead.adset_id, 160), form_id: clean(lead.form_id, 160),
    campaign: clean(lead.campaign_name || lead.campaign_id, 300),
    metadata: {
      campaignId: clean(lead.campaign_id, 160), adsetId: clean(lead.adset_id, 160),
      fieldData: (Array.isArray(lead.field_data) ? lead.field_data : []).slice(0, 80).map((field) => ({ name: clean(field?.name, 100), values: (Array.isArray(field?.values) ? field.values : []).slice(0, 10).map((value) => clean(value, 500)) })),
    },
  };
}

async function runBackup(env) {
  if (!env.DB) throw new Error("Meta backup database binding is missing");
  const connection = await getSelectedMeta(env.DB, env);
  if (!connection?.pageToken) throw new Error("No encrypted Meta Page connection is selected");
  if (connection.record.expiresAt && connection.record.expiresAt <= Date.now()) throw new Error("Meta Page token expired; replace the System User token and reconnect Meta");
  const version = clean(env.META_API_VERSION || "", 20);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("Meta Graph API version is not configured");
  const startedAt = Date.now();
  const checkpoint = await getSettings(env.DB, "meta_backup_watermark");
  const since = Math.max(0, Number(checkpoint?.timestamp) || startedAt - 7 * 86400000);
  const token = connection.pageToken;

  const formsUrl = new URL(`https://${GRAPH_HOST}/${version}/${encodeURIComponent(connection.page.id)}/leadgen_forms`);
  formsUrl.searchParams.set("fields", "id");
  formsUrl.searchParams.set("limit", "100");
  formsUrl.searchParams.set("access_token", token);
  let forms = 0;
  let leadsRead = 0;
  let inserted = 0;
  let formsPageUrl = formsUrl;
  while (formsPageUrl) {
    const formPage = await graphPage(formsPageUrl);
    for (const form of formPage.data || []) {
      const formId = clean(form.id, 160);
      if (!formId) continue;
      forms++;
      const leadsUrl = new URL(`https://${GRAPH_HOST}/${version}/${encodeURIComponent(formId)}/leads`);
      leadsUrl.searchParams.set("fields", "id,created_time,field_data,ad_id,adset_id,form_id,campaign_id,campaign_name");
      leadsUrl.searchParams.set("limit", "100");
      leadsUrl.searchParams.set("filtering", JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: Math.floor((since - OVERLAP_MS) / 1000) }]));
      leadsUrl.searchParams.set("access_token", token);
      let leadsPageUrl = leadsUrl;
      while (leadsPageUrl) {
        const page = await graphPage(leadsPageUrl);
        for (const lead of page.data || []) {
          leadsRead++;
          if (leadsRead > MAX_LEADS_PER_RUN) throw new Error("Meta backup batch limit reached; checkpoint left unchanged");
          const externalId = clean(lead.id, 300);
          if (!externalId) continue;
          const existing = await env.DB.prepare("SELECT id FROM leads WHERE platform = 'meta_lead' AND external_id = ? LIMIT 1").bind(externalId).first();
          if (existing) continue;
          const mapped = fieldsOf({ ...lead, form_id: lead.form_id || formId });
          await insertExternalLead(env.DB, "meta_lead", externalId, { ...mapped, platformPageId: connection.page.id });
          inserted++;
        }
        leadsPageUrl = page.paging?.next ? new URL(page.paging.next) : null;
      }
    }
    formsPageUrl = formPage.paging?.next ? new URL(formPage.paging.next) : null;
  }
  await saveSettings(env.DB, "meta_backup_watermark", { timestamp: startedAt });
  const metaRecord = await getMetaConnection(env.DB);
  if (metaRecord) {
    metaRecord.lastLeadSyncAt = startedAt;
    await persistMetaConnection(env.DB, metaRecord);
  }
  console.log(JSON.stringify({ event: "meta_backup_complete", forms, leadsRead, inserted }));
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === "0 */3 * * *") {
      ctx.waitUntil(Promise.allSettled([syncMetaAnalytics(env), syncMetaAds(env)]).then((results) => {
        for (const [index, result] of results.entries()) {
          if (result.status === "rejected") console.error(index === 0 ? "Meta Analytics sync failed" : "Meta Ads sync failed", clean(result.reason?.message, 200));
          else console.log(JSON.stringify(index === 0
            ? { event: "meta_analytics_complete", ...result.value }
            : { event: "meta_ads_complete", ...result.value }));
        }
      }));
      return;
    }
    ctx.waitUntil(Promise.allSettled([runBackup(env), runInstagramSync(env, { actor: { email: "instagram-sync-cron" } })]).then(([backup, instagram]) => {
      if (backup.status === "rejected") console.error("Meta backup failed; watermark was not advanced", clean(backup.reason?.message, 200));
      if (instagram.status === "rejected") console.error("Instagram sync failed", clean(instagram.reason?.message, 200));
      else console.log(JSON.stringify({ event: "instagram_sync_complete", ...instagram.value }));
    }));
  },
};
