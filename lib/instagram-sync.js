// Polls Instagram comments and DMs via the Graph API (no webhook required) and
// turns qualifying activity into leads, deduped by Instagram's own comment /
// message id in ig_inbox.
import { getConnectedInstagram, logInstagramActivity, upsertInstagramLead } from "./instagram-connect.js";
import { saveSettings } from "./leads.js";
import { igGet, metaVersion } from "../functions/api/instagram/_shared.js";

const clean = (value, limit = 2000) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, limit);
const safeMsg = (error) => clean(error?.message || "request failed", 200);

const ENQUIRY_KEYWORDS = [
  "fees", "fee", "admission", "batch", "demo", "course", "coaching", "details", "price", "join",
  "neet", "jee", "upsc", "class", "timing", "contact", "number", "call", "whatsapp",
  "evlo", "evvalavu", "enna fees", "sera", "seranum", "kattanum",
  "எவ்வளவு", "கட்டணம்",
  "சேர", "விவரம்", "பயிற்சி",
];

export function looksLikeEnquiry(text) {
  const value = String(text || "");
  if (!value) return false;
  if (value.includes("?")) return true;
  const lower = value.toLowerCase();
  return ENQUIRY_KEYWORDS.some((keyword) => lower.includes(keyword));
}

async function ingestInboxItem(db, item, { igUserId, requireEnquiry }) {
  const existing = await db.prepare("SELECT id FROM ig_inbox WHERE id = ? LIMIT 1").bind(item.id).first();
  if (existing) return { status: "duplicate" };
  const qualifies = item.kind === "dm" || !requireEnquiry || looksLikeEnquiry(item.text);
  let leadId = null, isNewLead = false;
  if (qualifies) {
    const upserted = await upsertInstagramLead(db, igUserId, item.fromId, {
      source: "Instagram", createdAt: item.createdAt, name: item.username || undefined, notes: item.text,
    });
    leadId = upserted.leadId; isNewLead = upserted.isNew;
    const now = Date.now();
    if (item.kind === "dm") {
      await db.prepare("UPDATE leads SET last_in = max(last_in, ?), last_inbound_at = max(last_inbound_at, ?), updated_at = ? WHERE id = ?")
        .bind(item.createdAt, item.createdAt, now, leadId).run();
    } else {
      await db.prepare("UPDATE leads SET last_in = max(last_in, ?), updated_at = ? WHERE id = ?")
        .bind(item.createdAt, now, leadId).run();
    }
  }
  await db.prepare(`INSERT OR IGNORE INTO ig_inbox
      (id, kind, media_id, conversation_id, from_id, username, text, created_at, lead_id, replied_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
    .bind(item.id, item.kind, item.mediaId, item.conversationId, item.fromId, item.username, item.text, item.createdAt, leadId).run();
  return { status: isNewLead ? "new_lead" : (leadId ? "updated_lead" : "logged"), leadId };
}

export async function runInstagramSync(env, { actor } = {}) {
  if (!env.DB) throw new Error("D1 binding is missing");
  const connected = await getConnectedInstagram(env.DB, env);
  if (!connected) return { connected: false, newLeads: 0, updatedLeads: 0, comments: 0, dms: 0, errors: [] };
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const { igUserId, token } = connected;
  const errors = [];
  let comments = 0, dms = 0;
  const newLeadIds = new Set(), updatedLeadIds = new Set();

  let mediaIds = [];
  try {
    const media = await igGet(version, `${encodeURIComponent(igUserId)}/media`, { fields: "id", limit: 25, access_token: token });
    mediaIds = (media.data || []).map((item) => clean(item.id, 160)).filter(Boolean);
  } catch (error) { errors.push(`media: ${safeMsg(error)}`); }

  for (const mediaId of mediaIds) {
    let items = [];
    try {
      const resp = await igGet(version, `${encodeURIComponent(mediaId)}/comments`, { fields: "id,text,username,timestamp,from", limit: 50, access_token: token });
      items = resp.data || [];
    } catch (error) { errors.push(`comments ${mediaId}: ${safeMsg(error)}`); continue; }
    for (const comment of items) {
      const fromId = clean(comment.from?.id, 160);
      if (!fromId || fromId === igUserId) continue;
      const result = await ingestInboxItem(env.DB, {
        id: clean(comment.id, 300), kind: "comment", mediaId, conversationId: "",
        fromId, username: clean(comment.username || comment.from?.username || "", 160),
        text: clean(comment.text, 5000), createdAt: Date.parse(comment.timestamp || "") || Date.now(),
      }, { igUserId, requireEnquiry: true });
      if (result.status === "duplicate") continue;
      comments++;
      if (result.status === "new_lead") newLeadIds.add(result.leadId);
      else if (result.status === "updated_lead") updatedLeadIds.add(result.leadId);
    }
  }

  let conversations = [];
  try {
    const resp = await igGet(version, `${encodeURIComponent(igUserId)}/conversations`, {
      platform: "instagram", fields: "id,participants,updated_time,messages.limit(10){id,message,from,created_time}", access_token: token,
    });
    conversations = resp.data || [];
  } catch (error) { errors.push(`conversations: ${safeMsg(error)}`); }

  for (const conversation of conversations) {
    const participants = conversation.participants?.data || [];
    const messages = conversation.messages?.data || [];
    for (const message of messages) {
      const fromId = clean(message.from?.id, 160);
      if (!fromId || fromId === igUserId) continue;
      const participant = participants.find((p) => clean(p.id, 160) === fromId);
      const result = await ingestInboxItem(env.DB, {
        id: clean(message.id, 300), kind: "dm", mediaId: "", conversationId: clean(conversation.id, 300),
        fromId, username: clean(participant?.username || "", 160),
        text: clean(message.message, 5000), createdAt: Date.parse(message.created_time || "") || Date.now(),
      }, { igUserId, requireEnquiry: false });
      if (result.status === "duplicate") continue;
      dms++;
      if (result.status === "new_lead") newLeadIds.add(result.leadId);
      else if (result.status === "updated_lead") updatedLeadIds.add(result.leadId);
    }
  }
  for (const id of newLeadIds) updatedLeadIds.delete(id);

  const stats = {
    connected: true, newLeads: newLeadIds.size, updatedLeads: updatedLeadIds.size,
    comments, dms, errors, lastSyncAt: Date.now(),
  };
  await saveSettings(env.DB, "instagram_sync", stats).catch(() => {});
  await logInstagramActivity(env.DB, actor || { email: "instagram-sync" }, "instagram_sync",
    `comments=${comments} dms=${dms} newLeads=${stats.newLeads} updatedLeads=${stats.updatedLeads} errors=${errors.length}`).catch(() => {});
  return stats;
}
