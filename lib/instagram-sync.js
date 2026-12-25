// Reads Instagram comments and DMs for each connected account into ig_inbox and
// turns enquiries into leads. A run costs two Graph calls and a small, fixed
// number of D1 queries per account, so it keeps working as accounts are added.
import { listConnectedInstagram, listInstagramAccounts, logInstagramActivity, upsertInstagramLead } from "./instagram-connect.js";
import { getSettings, saveSettings } from "./leads.js";
import { igGet, metaVersion } from "../functions/api/instagram/_shared.js";

const LEADS_PER_RUN = 6;
const clean = (value, limit = 2000) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, limit);
const safeMsg = (error) => clean(error?.message || "request failed", 200);

const ENQUIRY_KEYWORDS = [
  "fees", "fee", "admission", "batch", "demo", "course", "coaching", "details", "price", "join",
  "neet", "jee", "upsc", "class", "timing", "contact", "number", "call", "whatsapp",
  "evlo", "evvalavu", "enna fees", "sera", "seranum", "kattanum",
  "எவ்வளவு", "கட்டணம்",
  "சேர", "விவரம்", "பயிற்சி",
];
export const DEFAULT_KEYWORDS = ["neet", "jee", "upsc", "fees", "admission"];

export function cleanKeywords(list) {
  return [...new Set((Array.isArray(list) ? list : []).map((word) => clean(word, 40).toLowerCase()).filter(Boolean))].slice(0, 20);
}

export async function getKeywords(db) {
  const saved = await getSettings(db, "instagram_keywords");
  return Array.isArray(saved?.words) ? cleanKeywords(saved.words) : DEFAULT_KEYWORDS;
}

export function looksLikeEnquiry(text, extra = []) {
  const value = String(text || "");
  if (!value) return false;
  if (value.includes("?")) return true;
  const lower = value.toLowerCase();
  return ENQUIRY_KEYWORDS.some((keyword) => lower.includes(keyword)) || extra.some((keyword) => lower.includes(keyword));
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

// ig_inbox first held one account, so it had no account column. Pages does not
// run migrations on deploy; add the column once, the first time it is needed.
const inboxReady = new WeakSet();
export async function ensureInbox(db) {
  if (inboxReady.has(db)) return;
  const info = await db.prepare("PRAGMA table_info(ig_inbox)").all();
  if (!(info.results || []).some((column) => column.name === "ig_user_id")) {
    try { await db.prepare("ALTER TABLE ig_inbox ADD COLUMN ig_user_id TEXT NOT NULL DEFAULT ''").run(); }
    catch (error) { if (!/duplicate column/i.test(String(error?.message))) throw error; }
    await db.prepare(`UPDATE ig_inbox SET ig_user_id = COALESCE((SELECT platform_page_id FROM leads WHERE leads.id = ig_inbox.lead_id), '') WHERE ig_user_id = ''`).run();
  }
  await db.prepare("CREATE INDEX IF NOT EXISTS ig_inbox_account ON ig_inbox(ig_user_id, kind, created_at DESC)").run();
  inboxReady.add(db);
}

// Stores items (newest version of username / conversation wins only where blank) and returns the ids that are new.
export async function storeInboxItems(db, igUserId, items) {
  if (!items.length) return [];
  const payload = JSON.stringify(items);
  const known = await db.prepare("SELECT id FROM ig_inbox WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?))").bind(payload).all();
  const seen = new Set((known.results || []).map((row) => row.id));
  const fresh = items.filter((item) => !seen.has(item.id));
  if (fresh.length) {
    await db.prepare(`INSERT OR IGNORE INTO ig_inbox (id, kind, media_id, conversation_id, from_id, username, text, created_at, lead_id, replied_at, ig_user_id)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.mediaId'), json_extract(value, '$.conversationId'),
        json_extract(value, '$.fromId'), json_extract(value, '$.username'), json_extract(value, '$.text'), json_extract(value, '$.createdAt'), NULL,
        json_extract(value, '$.repliedAt'), ? FROM json_each(?)`).bind(igUserId, JSON.stringify(fresh)).run();
  }
  if (seen.size) {
    await db.prepare(`UPDATE ig_inbox SET ig_user_id = ?1,
        username = CASE WHEN ig_inbox.username = '' THEN json_extract(j.value, '$.username') ELSE ig_inbox.username END,
        conversation_id = CASE WHEN ig_inbox.conversation_id = '' THEN json_extract(j.value, '$.conversationId') ELSE ig_inbox.conversation_id END,
        replied_at = COALESCE(ig_inbox.replied_at, json_extract(j.value, '$.repliedAt'))
      FROM json_each(?2) AS j WHERE ig_inbox.id = json_extract(j.value, '$.id')
        AND (ig_inbox.ig_user_id = '' OR (ig_inbox.username = '' AND json_extract(j.value, '$.username') <> '')
          OR (ig_inbox.conversation_id = '' AND json_extract(j.value, '$.conversationId') <> '')
          OR (ig_inbox.replied_at IS NULL AND json_extract(j.value, '$.repliedAt') IS NOT NULL))`)
      .bind(igUserId, payload).run();
  }
  return fresh.map((item) => item.id);
}

// One lead per person. Everything that person wrote to this account is linked to it.
export async function leadFromInbox(db, igUserId, rows) {
  const newest = rows[0];
  const joined = rows.map((row) => row.text).join(" ");
  const fields = extractEnquiryFields(joined);
  const username = rows.map((row) => row.username).find(Boolean) || "";
  const createdAt = Math.max(...rows.map((row) => row.created_at));
  const { leadId, isNew } = await upsertInstagramLead(db, igUserId, newest.from_id, {
    source: "Instagram", createdAt, name: username || undefined, notes: newest.text,
    exam: fields.exam, classStage: fields.classStage, intent: fields.intent,
  });
  const lastDm = Math.max(0, ...rows.filter((row) => row.kind === "dm").map((row) => row.created_at));
  await db.batch([
    db.prepare(`UPDATE leads SET last_in = max(last_in, ?), last_inbound_at = max(last_inbound_at, ?), updated_at = ?,
        name = CASE WHEN name IN ('', 'Instagram enquiry') AND ? <> '' THEN ? ELSE name END,
        metadata_json = json_set(metadata_json, '$.igKind', ?) WHERE id = ?`)
      .bind(createdAt, lastDm, Date.now(), username, username, newest.kind, leadId),
    db.prepare("UPDATE ig_inbox SET lead_id = ? WHERE ig_user_id = ? AND from_id = ? AND lead_id IS NULL").bind(leadId, igUserId, newest.from_id),
  ]);
  return { leadId, isNew };
}

async function makeLeads(db, igUserId, keywords) {
  const waiting = await db.prepare(`SELECT id, kind, from_id, username, text, created_at FROM ig_inbox
    WHERE ig_user_id = ? AND lead_id IS NULL AND from_id <> '' ORDER BY created_at DESC LIMIT 400`).bind(igUserId).all();
  const people = new Map();
  for (const row of waiting.results || []) {
    if (!people.has(row.from_id)) people.set(row.from_id, []);
    people.get(row.from_id).push(row);
  }
  const ready = [...people.values()].filter((rows) => rows.some((row) => row.kind === "dm" || looksLikeEnquiry(row.text, keywords)));
  let created = 0, updated = 0;
  for (const rows of ready.slice(0, LEADS_PER_RUN)) {
    if ((await leadFromInbox(db, igUserId, rows)).isNew) created++; else updated++;
  }
  return { created, updated };
}

const timeOf = (value) => Date.parse(value || "") || 0;

async function readComments(version, connected) {
  const base = "id,text,username,timestamp,from";
  const own = (person, name) => clean(person?.id, 160) === connected.igUserId || (!!connected.username && clean(name || person?.username, 160) === connected.username);
  let media;
  const path = `${encodeURIComponent(connected.igUserId)}/media`;
  try {
    media = await igGet(version, path, { fields: `id,comments.limit(50){${base},replies.limit(10){${base}}}`, limit: 25, access_token: connected.token });
  } catch {
    media = await igGet(version, path, { fields: `id,comments.limit(50){${base}}`, limit: 25, access_token: connected.token });
  }
  const items = [];
  for (const post of media.data || []) {
    for (const comment of post.comments?.data || []) {
      const replies = comment.replies?.data || [];
      const answer = replies.find((reply) => own(reply.from, reply.username));
      for (const entry of [comment, ...replies]) {
        const name = entry.username || entry.from?.username || "";
        if (own(entry.from, name)) continue;
        const id = clean(entry.id, 300), fromId = clean(entry.from?.id, 160);
        if (!id) continue;
        items.push({
          id, kind: "comment", mediaId: clean(post.id, 160), conversationId: "", fromId, username: clean(name, 160), text: clean(entry.text, 5000),
          createdAt: timeOf(entry.timestamp) || Date.now(), repliedAt: entry === comment && answer ? timeOf(answer.timestamp) || Date.now() : null,
        });
      }
    }
  }
  return items;
}

async function readMessages(version, connected) {
  const response = await igGet(version, `${encodeURIComponent(connected.igUserId)}/conversations`, {
    platform: "instagram", fields: "id,participants{id,username},messages.limit(20){id,message,from,created_time}", limit: 25, access_token: connected.token,
  });
  const items = [];
  for (const conversation of response.data || []) {
    const people = conversation.participants?.data || [];
    const messages = conversation.messages?.data || [];
    const own = (from) => clean(from?.id, 160) === connected.igUserId || (!!connected.username && clean(from?.username, 160) === connected.username);
    const lastAnswer = Math.max(0, ...messages.filter((message) => own(message.from)).map((message) => timeOf(message.created_time)));
    for (const message of messages) {
      const fromId = clean(message.from?.id, 160), id = clean(message.id, 300);
      if (!fromId || !id || own(message.from)) continue;
      const createdAt = timeOf(message.created_time) || Date.now();
      items.push({
        id, kind: "dm", mediaId: "", conversationId: clean(conversation.id, 300), fromId,
        username: clean(message.from?.username || people.find((person) => clean(person.id, 160) === fromId)?.username || "", 160),
        text: clean(message.message, 5000) || "[Photo, video or sticker]", createdAt, repliedAt: lastAnswer >= createdAt ? lastAnswer : null,
      });
    }
  }
  return items;
}

async function syncOneAccount(env, version, connected, keywords) {
  const label = connected.username ? `@${connected.username}` : connected.igUserId;
  const errors = [];
  let comments = 0, dms = 0, leads = { created: 0, updated: 0 };
  try { comments = (await storeInboxItems(env.DB, connected.igUserId, await readComments(version, connected))).length; }
  catch (error) { errors.push(`${label} comments: ${safeMsg(error)}`); }
  try { dms = (await storeInboxItems(env.DB, connected.igUserId, await readMessages(version, connected))).length; }
  catch (error) { errors.push(`${label} conversations: ${safeMsg(error)}`); }
  try { leads = await makeLeads(env.DB, connected.igUserId, keywords); }
  catch (error) { errors.push(`${label} leads: ${safeMsg(error)}`); }
  return { igUserId: connected.igUserId, username: connected.username, comments, dms, newLeads: leads.created, updatedLeads: leads.updated, errors, at: Date.now() };
}

// Syncs one account when `account` is given, otherwise every account.
export async function runInstagramSync(env, { actor, account = "" } = {}) {
  if (!env.DB) throw new Error("D1 binding is missing");
  const all = await listConnectedInstagram(env.DB, env);
  const chosen = account ? all.filter((item) => item.igUserId === account) : all;
  if (!chosen.length) return { connected: false, newLeads: 0, updatedLeads: 0, comments: 0, dms: 0, errors: [], accounts: [] };
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) throw new Error("META_API_VERSION is not configured");
  await ensureInbox(env.DB);
  const keywords = await getKeywords(env.DB);
  const results = [];
  for (const connected of chosen) results.push(await syncOneAccount(env, version, connected, keywords));

  const previous = (await getSettings(env.DB, "instagram_sync"))?.accounts || [];
  const merged = all.map((item) => results.find((row) => row.igUserId === item.igUserId) || previous.find((row) => row.igUserId === item.igUserId)).filter(Boolean)
    .map((row) => ({ ...row, errors: Array.isArray(row.errors) ? row.errors : [] }));
  const sum = (key) => merged.reduce((total, row) => total + (Number(row[key]) || 0), 0);
  const stats = {
    connected: true, newLeads: sum("newLeads"), updatedLeads: sum("updatedLeads"), comments: sum("comments"), dms: sum("dms"),
    errors: merged.flatMap((row) => row.errors), accounts: merged, lastSyncAt: Date.now(),
  };
  await saveSettings(env.DB, "instagram_sync", stats).catch(() => {});
  const found = results.reduce((total, row) => total + row.comments + row.dms + row.newLeads, 0);
  if (found) await logInstagramActivity(env.DB, actor || { email: "instagram-sync" }, "instagram_sync",
    `accounts=${results.length} comments=${results.reduce((n, r) => n + r.comments, 0)} dms=${results.reduce((n, r) => n + r.dms, 0)} newLeads=${results.reduce((n, r) => n + r.newLeads, 0)}`).catch(() => {});
  return stats;
}

// Background run without a signed-in user: takes the account that has waited longest, at most once every few minutes.
export async function runStalestAccount(env, minAgeMs) {
  const rows = await listInstagramAccounts(env.DB);
  if (!rows.length) return { ran: false };
  const last = new Map(((await getSettings(env.DB, "instagram_sync"))?.accounts || []).map((row) => [row.igUserId, row.at || 0]));
  const next = rows.map((row) => row.ig_user_id).sort((a, b) => (last.get(a) || 0) - (last.get(b) || 0))[0];
  if (Date.now() - (last.get(next) || 0) < minAgeMs) return { ran: false };
  await runInstagramSync(env, { account: next });
  return { ran: true };
}
