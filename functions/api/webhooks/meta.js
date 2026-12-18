import { clean, insertExternalLead, json, safeEqual } from "./_shared.js";
import { saveLead } from "../../../lib/leads.js";
import { getMetaConnection, getSelectedMeta, persistMetaConnection } from "../../../lib/meta-connect.js";
import { graphRequest, metaVersion, safeMetaError } from "../meta/_shared.js";

const encoder = new TextEncoder();

async function validSignature(raw, signature, secret) {
  if (!signature?.startsWith("sha256=") || !secret) return false;
  try {
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
    const suppliedHex = signature.slice(7);
    if (!/^[0-9a-f]{64}$/i.test(suppliedHex)) return false;
    const supplied = Uint8Array.from(suppliedHex.match(/../g), (byte) => Number.parseInt(byte, 16));
    let diff = expected.length ^ supplied.length;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ (supplied[i] || 0);
    return diff === 0;
  } catch { return false; }
}

function leadFields(payload) {
  const fields = {};
  for (const field of Array.isArray(payload?.field_data) ? payload.field_data : []) {
    const key = clean(field?.name, 100).toLowerCase();
    const value = Array.isArray(field?.values) ? clean(field.values[0], 500) : "";
    if (key && value) fields[key] = value;
  }
  const name = fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(" ");
  return {
    name: name || fields.name || fields.email || fields.phone_number || "Meta enquiry",
    phone: fields.phone_number || fields.phone || "",
    email: (fields.email || "").toLowerCase(),
    city: fields.city || "",
    course: fields.course || fields.program || "",
    exam: fields.exam || "",
    classStage: fields.graduation_year || fields.class || "",
  };
}

async function fetchLeadDetails(leadId, token, env) {
  const fields = "id,created_time,field_data,ad_id,adset_id,form_id,campaign_id,campaign_name";
  const data = await graphRequest(metaVersion(env), leadId, { fields, access_token: token });
  if (!data.id) throw new Error("Meta Graph API lead lookup failed");
  const createdAt = Date.parse(data.created_time || "");
  return {
    ...leadFields(data),
    source: "Meta ad form", stage: "new", score: 0,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    ad_id: clean(data.ad_id, 160), adset_id: clean(data.adset_id, 160), form_id: clean(data.form_id, 160),
    campaign: clean(data.campaign_name || data.campaign_id, 300),
    metadata: {
      campaignId: clean(data.campaign_id, 160),
      adsetId: clean(data.adset_id, 160),
      fieldData: (Array.isArray(data.field_data) ? data.field_data : []).slice(0, 80).map((field) => ({
        name: clean(field?.name, 100), values: (Array.isArray(field?.values) ? field.values : []).slice(0, 10).map((value) => clean(value, 500)),
      })),
    },
  };
}

async function ingestMessage(db, platform, pageId, messageEvent) {
  const senderId = clean(messageEvent?.sender?.id, 160);
  const recipientId = clean(messageEvent?.recipient?.id, 160);
  const message = messageEvent?.message;
  if (!senderId || !message || message.is_echo || !message.mid) return;
  const businessId = pageId || recipientId;
  const userId = senderId === businessId ? recipientId : senderId;
  if (!userId || userId === businessId) return;
  const timestamp = Number(messageEvent.timestamp) || Date.now();
  const text = clean(message.text || (message.attachments?.length ? "[Attachment]" : ""), 10000);
  if (!text) return;
  let row = await db.prepare(`SELECT id FROM leads WHERE platform = ? AND platform_user_id = ? AND platform_page_id = ? LIMIT 1`)
    .bind(platform, userId, businessId).first();
  const leadId = row?.id || `${platform}:${businessId}:${userId}`.slice(0, 160);
  if (!row) {
    await saveLead(db, leadId, {
      id: leadId, name: `${platform === "instagram" ? "Instagram" : "Messenger"} enquiry`,
      source: platform === "instagram" ? "Instagram" : "Messenger", stage: "new", score: 0,
      platform, platformUserId: userId, platformPageId: businessId, externalId: null,
      createdAt: timestamp, lastIn: timestamp, lastInboundAt: timestamp,
    });
  }
  const messageId = crypto.randomUUID();
  const result = await db.prepare(`INSERT OR IGNORE INTO messages
    (id, lead_id, client_key, platform_message_id, dir, text, by, at, platform, status, metadata_json)
    VALUES (?, ?, ?, ?, 'in', ?, 'Student', ?, ?, 'received', '{}')`)
    .bind(messageId, leadId, `${platform}:${message.mid}`, clean(message.mid, 240), text, timestamp, platform).run();
  if (result.meta?.changes) {
    await db.prepare(`UPDATE leads SET last_in = max(last_in, ?), last_inbound_at = max(last_inbound_at, ?), updated_at = ? WHERE id = ?`)
      .bind(timestamp, timestamp, Date.now(), leadId).run();
  }
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") || "";
  const challenge = url.searchParams.get("hub.challenge") || "";
  if (mode !== "subscribe" || !challenge || !env.META_VERIFY_TOKEN || !safeEqual(token, env.META_VERIFY_TOKEN)) {
    return new Response("Forbidden", { status: 403, headers: { "cache-control": "no-store" } });
  }
  return new Response(challenge, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const secret = String(env.META_APP_SECRET || "");
  if (secret.length < 16) return json(503, { error: "Meta webhook is not configured" });
  if (!/^v\d+\.\d+$/.test(String(env.META_API_VERSION || "").trim())) return json(503, { error: "Meta Graph API version is not configured" });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > 1024 * 1024) return json(413, { error: "Webhook payload is too large" });
  if (!await validSignature(raw, request.headers.get("x-hub-signature-256"), secret)) return json(401, { error: "Invalid Meta webhook signature" });
  let body;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json(400, { error: "Invalid Meta webhook payload" }); }
  if (!["page", "instagram"].includes(body.object) || !Array.isArray(body.entry)) return json(200, { ok: true, ignored: true });
  let connection;
  try { connection = await getSelectedMeta(env.DB, env); } catch { return json(503, { error: "Meta token encryption is not configured" }); }
  if (!connection?.pageToken) return json(503, { error: "Connect a Meta Page in Meta setup before receiving events" });
  try {
    const record = await getMetaConnection(env.DB);
    if (record) {
      record.lastLeadSyncAt = Date.now();
      await persistMetaConnection(env.DB, record);
    }
    for (const entry of body.entry) {
      const businessId = clean(entry.id, 160);
      if (body.object === "page" && businessId !== connection.page.id) continue;
      if (body.object === "instagram" && (!connection.selected.instagramId || businessId !== connection.selected.instagramId)) continue;
      for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
        if (change.field !== "leadgen") continue;
        const value = change.value || {};
        const pageId = clean(value.page_id || businessId, 160);
        const leadId = clean(value.leadgen_id, 300);
        if (!leadId) continue;
        const lead = await fetchLeadDetails(leadId, connection.pageToken, env);
        lead.ad_id ||= clean(value.ad_id, 160);
        lead.adset_id ||= clean(value.adset_id, 160);
        lead.form_id ||= clean(value.form_id, 160);
        lead.platformPageId = pageId;
        await insertExternalLead(env.DB, "meta_lead", leadId, lead);
      }
      for (const event of Array.isArray(entry.messaging) ? entry.messaging : [])
        await ingestMessage(env.DB, body.object === "instagram" ? "instagram" : "messenger", businessId, event);
    }
    return json(200, { ok: true });
  } catch (error) {
    return json(500, { error: `Could not process the Meta lead webhook: ${safeMetaError(error)}` });
  }
}
