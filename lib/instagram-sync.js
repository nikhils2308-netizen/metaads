// Polls Instagram comments and DMs via the Graph API (no webhook required) and
// turns qualifying activity into leads, deduped by Instagram's own comment /
// message id in ig_inbox.
import { listConnectedInstagram, logInstagramActivity, upsertInstagramLead } from "./instagram-connect.js";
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

// Mirrors the client's rule-based extraction (ruleReply) so a first message
// like "Neet fees" fills exam/intent the same way the AI chat would.
export function extractEnquiryFields(text) {
  const value = String(text || "");
  const lower = value.toLowerCase();
  const examMatch = value.match(/\b(neet|jee|upsc|tnpsc|cuet|foundation|banking|ssc)\b/i);
  const classMatch = value.match(/\b(1[0-2]|[6-9])\s*(th|std|standard)\b|\b(dropper|repeater|long term|college)\b/i);
  const intent = {};
  if (/fee|fees|evlo|kattanam|கட்டணம்|cost|price/i.test(lower)) intent.fees = true;
  if (/counsel|meet|visit|demo|appointment|ஆலோசனை/i.test(lower)) intent.counselling = true;
  return { exam: examMatch ? examMatch[1].toUpperCase() : "", classStage: classMatch ? classMatch[0] : "", intent };
}

async function fixLeadName(db, leadId, username) {
  if (!leadId || !username) return false;
  const lead = await db.prepare("SELECT name FROM leads WHERE id = ? LIMIT 1").bind(leadId).first();
  if (!lead || lead.name === username) return false;
  if (lead.name && lead.name !== "Instagram enquiry") return false;
  await db.prepare("UPDATE leads SET name = ?, updated_at = ? WHERE id = ?").bind(username, Date.now(), leadId).run();
  return true;
}

async function markIgKind(db, leadId, kind) {
  if (!leadId) return;
  await db.prepare("UPDATE leads SET metadata_json = json_set(metadata_json, '$.igKind', ?) WHERE id = ?").bind(kind, leadId).run();
}

async function ingestInboxItem(db, item, { igUserId, requireEnquiry }) {
  const existing = await db.prepare("SELECT id, lead_id FROM ig_inbox WHERE id = ? LIMIT 1").bind(item.id).first();
  if (existing) {
    let nameFixed = false;
    if (existing.lead_id) {
      nameFixed = await fixLeadName(db, existing.lead_id, item.username);
      await markIgKind(db, existing.lead_id, item.kind);
    }
    return { status: "duplicate", leadId: existing.lead_id, nameFixed };
  }
  const qualifies = item.kind === "dm" || !requireEnquiry || looksLikeEnquiry(item.text);
  let leadId = null, isNewLead = false;
  if (qualifies) {
    const fields = extractEnquiryFields(item.text);
    const upserted = await upsertInstagramLead(db, igUserId, item.fromId, {
      source: "Instagram", createdAt: item.createdAt, name: item.username || undefined, notes: item.text,
      exam: fields.exam, classStage: fields.classStage, intent: fields.intent,
    });
    leadId = upserted.leadId; isNewLead = upserted.isNew;
    if (!isNewLead) await fixLeadName(db, leadId, item.username);
    await markIgKind(db, leadId, item.kind);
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

// Syncs every connected Instagram account. Each account's comments and DMs
// become leads tied to that account (platform_page_id = its ig user id).
export async function runInstagramSync(env, { actor } = {}) {
  if (!env.DB) throw new Error("D1 binding is missing");
  const accounts = await listConnectedInstagram(env.DB, env);
  if (!accounts.length) return { connected: false, newLeads: 0, updatedLeads: 0, comments: 0, dms: 0, errors: [], accounts: [] };
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  const errors = [];
  let comments = 0, dms = 0;
  const newLeadIds = new Set(), updatedLeadIds = new Set();
  const perAccount = [];
  for (const connected of accounts) {
    const before = { comments, dms, errors: errors.length, newLeads: newLeadIds.size };
    const label = connected.username ? `@${connected.username}` : connected.igUserId;
    const counts = await syncOneAccount(env, version, connected, { newLeadIds, updatedLeadIds, errors, label });
    comments += counts.comments; dms += counts.dms;
    perAccount.push({
      igUserId: connected.igUserId, username: connected.username,
      comments: comments - before.comments, dms: dms - before.dms,
      newLeads: newLeadIds.size - before.newLeads, errors: errors.length - before.errors,
    });
  }
  for (const id of newLeadIds) updatedLeadIds.delete(id);

  const stats = {
    connected: true, newLeads: newLeadIds.size, updatedLeads: updatedLeadIds.size,
    comments, dms, errors, accounts: perAccount, lastSyncAt: Date.now(),
  };
  await saveSettings(env.DB, "instagram_sync", stats).catch(() => {});
  await logInstagramActivity(env.DB, actor || { email: "instagram-sync" }, "instagram_sync",
    `accounts=${accounts.length} comments=${comments} dms=${dms} newLeads=${stats.newLeads} updatedLeads=${stats.updatedLeads} errors=${errors.length}`).catch(() => {});
  return stats;
}

async function syncOneAccount(env, version, connected, { newLeadIds, updatedLeadIds, errors: allErrors, label }) {
  const { igUserId, token } = connected;
  const errors = { push: (message) => allErrors.push(`${label} ${message}`) };
  let comments = 0, dms = 0;
  const note = (result) => {
    if (result.status === "new_lead") newLeadIds.add(result.leadId);
    else if (result.status === "updated_lead") updatedLeadIds.add(result.leadId);
    else if (result.status === "duplicate" && result.nameFixed && result.leadId) updatedLeadIds.add(result.leadId);
  };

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
      let username = clean(comment.username || comment.from?.username || "", 160);
      if (!username) {
        try {
          const detail = await igGet(version, `${encodeURIComponent(comment.id)}`, { fields: "from{id,username}", access_token: token });
          username = clean(detail?.from?.username || "", 160);
        } catch (error) { errors.push(`comment username ${comment.id}: ${safeMsg(error)}`); }
      }
      const result = await ingestInboxItem(env.DB, {
        id: clean(comment.id, 300), kind: "comment", mediaId, conversationId: "",
        fromId, username, text: clean(comment.text, 5000), createdAt: Date.parse(comment.timestamp || "") || Date.now(),
      }, { igUserId, requireEnquiry: true });
      note(result);
      if (result.status !== "duplicate") comments++;
    }
  }

  let conversations = [];
  try {
    const resp = await igGet(version, `${encodeURIComponent(igUserId)}/conversations`, {
      platform: "instagram", fields: "id,participants{id,username},updated_time,messages.limit(10){id,message,from,created_time}", access_token: token,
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
      note(result);
      if (result.status !== "duplicate") dms++;
    }
  }
  return { comments, dms };
}
