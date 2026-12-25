import { allSpaces } from "../../../lib/workspace.js";
import { clean, json, safeEqual } from "./_shared.js";
import { listInstagramAccounts, logInstagramActivity, upsertInstagramLead } from "../../../lib/instagram-connect.js";
import { ensureInbox, getKeywords, looksLikeEnquiry, storeInboxItems } from "../../../lib/instagram-sync.js";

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

async function insertInboundMessage(db, leadId, clientKey, text, at) {
  const result = await db.prepare(`INSERT OR IGNORE INTO messages
      (id, lead_id, client_key, platform_message_id, dir, text, by, at, platform, status, metadata_json)
    VALUES (?, ?, ?, ?, 'in', ?, 'Student', ?, 'instagram_login', 'received', '{}')`)
    .bind(crypto.randomUUID(), leadId, clientKey, clientKey.slice(0, 240), text, at).run();
  if (result.meta?.changes) {
    await db.prepare(`UPDATE leads SET last_in = max(last_in, ?), last_inbound_at = max(last_inbound_at, ?), updated_at = ? WHERE id = ?`)
      .bind(at, at, Date.now(), leadId).run();
  }
}

async function ingestMessage(db, businessId, messageEvent) {
  const senderId = clean(messageEvent?.sender?.id, 160);
  const recipientId = clean(messageEvent?.recipient?.id, 160);
  const message = messageEvent?.message;
  if (!senderId || !message || message.is_echo || !message.mid) return;
  const userId = senderId === businessId ? recipientId : senderId;
  if (!userId || userId === businessId) return;
  const timestamp = Number(messageEvent.timestamp) || Date.now();
  const text = clean(message.text || (message.attachments?.length ? "[Attachment]" : ""), 10000);
  if (!text) return;
  await storeInboxItems(db, businessId, [{ id: clean(message.mid, 300), kind: "dm", mediaId: "", conversationId: "", fromId: userId, username: "", text: text.slice(0, 5000), createdAt: timestamp, repliedAt: null }]);
  const { leadId } = await upsertInstagramLead(db, businessId, userId, { source: "Instagram", createdAt: timestamp });
  await db.prepare("UPDATE ig_inbox SET lead_id = ? WHERE id = ?").bind(leadId, clean(message.mid, 300)).run();
  await insertInboundMessage(db, leadId, `instagram_login:${message.mid}`, text, timestamp);
}

function deliveredFields(body) {
  const fields = new Set();
  for (const entry of Array.isArray(body?.entry) ? body.entry : []) {
    if (Array.isArray(entry.messaging) && entry.messaging.length) fields.add("messages");
    for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
      if (change?.field) fields.add(clean(change.field, 40));
    }
  }
  return [...fields];
}

async function ingestComment(db, businessId, change, keywords) {
  const value = change?.value || {};
  const commentId = clean(value.id, 300);
  const fromId = clean(value.from?.id, 160);
  const text = clean(value.text, 10000);
  if (!commentId || !fromId || !text || fromId === businessId) return; // our own replies are not enquiries
  const timestamp = Date.now(), username = clean(value.from?.username, 160);
  await storeInboxItems(db, businessId, [{ id: commentId, kind: "comment", mediaId: clean(value.media?.id, 160), conversationId: "", fromId, username, text: text.slice(0, 5000), createdAt: timestamp, repliedAt: null }]);
  if (!looksLikeEnquiry(text, keywords)) return;
  const { leadId } = await upsertInstagramLead(db, businessId, fromId, { source: "Instagram comment", createdAt: timestamp, name: username || undefined });
  await db.prepare("UPDATE ig_inbox SET lead_id = ? WHERE id = ?").bind(leadId, commentId).run();
  await insertInboundMessage(db, leadId, `instagram_login:comment:${commentId}`, text, timestamp);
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
  if (secret.length < 16) return json(503, { error: "Instagram webhook is not configured" });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > 1024 * 1024) return json(413, { error: "Webhook payload is too large" });
  const signatureValid = await validSignature(raw, request.headers.get("x-hub-signature-256"), secret);
  let body = null;
  try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { body = null; }
  const objectName = clean(body?.object, 40) || "unknown";
  const fields = deliveredFields(body).join(",") || "none";
  await logInstagramActivity(env.DB, { email: "meta-webhook" }, "instagram_webhook_received",
    `object=${objectName} field=${fields} sig=${signatureValid ? "valid" : "invalid"}`);
  if (!signatureValid) return json(401, { error: "Invalid Instagram webhook signature" });
  if (!body) return json(400, { error: "Invalid Instagram webhook payload" });
  if (body.object !== "instagram" || !Array.isArray(body.entry)) return json(200, { ok: true, ignored: true });
  // Accept events for any connected Instagram account; ignore all others.
  try {
    // Each space takes only the events of the accounts it has connected.
    for (const { DB: db } of await allSpaces(env)) await ingest(db, body);
    return json(200, { ok: true });
  } catch (error) {
    return json(500, { error: `Could not process the Instagram webhook: ${String(error?.message || "unknown error").slice(0, 200)}` });
  }
}

async function ingest(db, body) {
  const connectedIds = new Set((await listInstagramAccounts(db)).map((row) => row.ig_user_id));
  if (!body.entry.some((entry) => connectedIds.has(clean(entry.id, 160)))) return;
  await ensureInbox(db);
  const keywords = await getKeywords(db);
  for (const entry of body.entry) {
    const businessId = clean(entry.id, 160);
    if (!connectedIds.has(businessId)) continue;
    for (const event of Array.isArray(entry.messaging) ? entry.messaging : []) await ingestMessage(db, businessId, event);
    for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
      if (change.field === "comments") await ingestComment(db, businessId, change, keywords);
    }
  }
}
