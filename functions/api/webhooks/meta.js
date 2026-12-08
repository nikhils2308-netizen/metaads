import { clean, insertExternalLead, json, safeEqual } from "./_shared.js";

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

async function fetchLeadDetails(leadId, env) {
  const token = String(env.META_PAGE_ACCESS_TOKEN || "");
  if (!token) throw new Error("Meta Page access token is not configured");
  const version = clean(env.META_GRAPH_VERSION || "v27.0", 20);
  const fields = "id,created_time,field_data,ad_id,form_id,campaign_id,campaign_name";
  const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(leadId)}`);
  url.searchParams.set("fields", fields);
  url.searchParams.set("access_token", token);
  const response = await fetch(url, { headers: { accept: "application/json" } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error || !data.id) throw new Error("Meta Graph API lead lookup failed");
  const createdAt = Date.parse(data.created_time || "");
  return {
    ...leadFields(data),
    source: "Meta ad form", stage: "new", score: 0,
    createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
    ad_id: clean(data.ad_id, 160), form_id: clean(data.form_id, 160),
    campaign: clean(data.campaign_name || data.campaign_id, 300),
    metadata: { campaignId: clean(data.campaign_id, 160) },
  };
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
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > 1024 * 1024) return json(413, { error: "Webhook payload is too large" });
  if (!await validSignature(raw, request.headers.get("x-hub-signature-256"), secret)) return json(401, { error: "Invalid Meta webhook signature" });
  let body;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return json(400, { error: "Invalid Meta webhook payload" }); }
  if (body.object !== "page" || !Array.isArray(body.entry)) return json(200, { ok: true, ignored: true });
  if (!env.META_PAGE_ACCESS_TOKEN) return json(503, { error: "Meta Page access token is not configured" });
  try {
    for (const entry of body.entry) {
      for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
        if (change.field !== "leadgen") continue;
        const value = change.value || {};
        const pageId = clean(value.page_id || entry.id, 160);
        if (env.META_PAGE_ID && pageId !== String(env.META_PAGE_ID)) continue;
        const leadId = clean(value.leadgen_id, 300);
        if (!leadId) continue;
        const lead = await fetchLeadDetails(leadId, env);
        lead.platformPageId = pageId;
        await insertExternalLead(env.DB, "meta_lead", leadId, lead);
      }
    }
    return json(200, { ok: true });
  } catch {
    return json(500, { error: "Could not process the Meta lead webhook" });
  }
}
