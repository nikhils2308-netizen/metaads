import { getSettings, saveSettings } from "./leads.js";

// Shared by incoming messages, polling and the one-time inbox backfill.
export function extractEnquiryFields(text) {
  const value = String(text || "");
  const exam = value.match(/\b(neet|jee|upsc|tnpsc|cuet|foundation|banking|ssc)\b/i);
  const classStage = value.match(/\b(1[0-2]|[6-9])\s*(th|std|standard)\b|\b(dropper|repeater|long term|college)\b/i);
  const intent = {};
  if (/fee|evlo|kattanam|கட்டணம்|cost|price/i.test(value)) intent.fees = true;
  if (/counsel|meet|visit|appointment|ஆலோசனை/i.test(value)) intent.counselling = true;
  if (/demo/i.test(value)) intent.demo = true;
  return { exam: exam ? exam[1].toUpperCase() : "", classStage: classStage ? classStage[0] : "", intent };
}

export async function enrichInstagramLead(db, leadId, item) {
  if (!leadId || !item.id) return;
  const kind = item.kind === "comment" ? "comment" : "dm";
  const at = Number(item.createdAt) || Date.now();
  const text = String(item.text || "").slice(0, 5000);
  const fields = extractEnquiryFields(text);
  const stamp = new Date(at).toISOString();
  const note = stamp + " · Instagram " + kind.toUpperCase() + ": " + text;
  // The ledger makes webhook retries, polling and backfill share one dedupe key.
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO ig_enquiry_processed (item_id, lead_id) VALUES (?, ?)")
      .bind(kind + ":" + item.id, leadId),
    db.prepare(`UPDATE leads SET
      exam = CASE WHEN trim(exam) = '' THEN ? ELSE exam END,
      class_stage = CASE WHEN trim(class_stage) = '' THEN ? ELSE class_stage END,
      intent_json = json_patch(?, coalesce(nullif(intent_json, ''), '{}')),
      notes = substr(CASE WHEN notes = '' THEN ? ELSE notes || char(10) || ? END, -10000),
      source = 'Instagram',
      metadata_json = json_set(coalesce(nullif(metadata_json, ''), '{}'), '$.igKind', ?),
      last_in = max(last_in, ?), updated_at = ?
      WHERE id = ? AND changes() = 1`)
      .bind(fields.exam, fields.classStage, JSON.stringify(fields.intent), note, note, kind, at, Date.now(), leadId),
    db.prepare(`UPDATE leads SET score = min(100, max(0,
      CASE WHEN trim(phone) <> '' THEN 15 ELSE 0 END +
      CASE WHEN trim(course) <> '' OR trim(exam) <> '' THEN 15 ELSE 0 END +
      CASE WHEN trim(class_stage) <> '' THEN 5 ELSE 0 END +
      CASE WHEN trim(exam_year) <> '' THEN CASE WHEN cast(exam_year AS integer) <= cast(strftime('%Y','now') AS integer) + 1 THEN 15 ELSE 5 END ELSE 0 END +
      CASE WHEN json_extract(intent_json, '$.fees') THEN 10 ELSE 0 END +
      CASE WHEN json_extract(intent_json, '$.counselling') THEN 20 ELSE 0 END +
      CASE WHEN json_extract(intent_json, '$.demo') THEN 10 ELSE 0 END +
      CASE WHEN stage IN ('booked', 'counselled') THEN 15 ELSE 0 END +
      CASE WHEN ? - coalesce(nullif(last_in, 0), created_at) < 86400000 THEN 10
        WHEN ? - coalesce(nullif(last_in, 0), created_at) > 345600000 THEN -15 ELSE 0 END
    )) WHERE id = ? AND changes() = 1`).bind(Date.now(), Date.now(), leadId),
  ]);
}

function readObject(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function leadScore(lead) {
  let score = 0;
  if (lead.phone) score += 15;
  if (lead.course || lead.exam) score += 15;
  if (lead.classStage) score += 5;
  if (lead.examYear) score += Number(lead.examYear) <= new Date().getFullYear() + 1 ? 15 : 5;
  if (lead.intent.fees) score += 10;
  if (lead.intent.counselling) score += 20;
  if (lead.intent.demo) score += 10;
  if (["booked", "counselled"].includes(lead.stage)) score += 15;
  const hours = (Date.now() - (lead.lastIn || lead.createdAt || Date.now())) / 3600000;
  if (hours < 24) score += 10;
  else if (hours > 96) score -= 15;
  return Math.max(0, Math.min(100, score));
}

// Version 2 also repairs leads already marked by the earlier backfill.
export async function backfillInstagramEnquiries(db) {
  const key = "instagram_enquiry_backfill_v2";
  const state = await getSettings(db, key) || {};
  if (state.done) return;
  let cursor = state.cursor || "";
  // Limit work per request. The next sync resumes if the inbox is large.
  for (let page = 0; page < 10; page++) {
    const result = await db.prepare(`SELECT id, name, platform_user_id, phone, course, exam, class_stage,
      exam_year, intent_json, notes, stage, last_in, created_at, updated_at
      FROM leads WHERE platform = 'instagram_login' AND id > ? ORDER BY id LIMIT 25`).bind(cursor).all();
    const leads = result.results || [];
    if (!leads.length) {
      await saveSettings(db, key, { cursor, done: true });
      return;
    }
    const ids = leads.map(lead => lead.id);
    const userIds = leads.map(lead => lead.platform_user_id).filter(Boolean);
    const names = leads.map(lead => String(lead.name || "").trim().toLowerCase()).filter(Boolean);
    const inbox = await db.prepare(`SELECT i.id, i.kind, i.text, i.created_at, i.lead_id, i.from_id, i.username
      FROM ig_inbox i WHERE i.lead_id IN (SELECT value FROM json_each(?))
      OR (coalesce(i.lead_id, '') = '' AND i.from_id IN (SELECT value FROM json_each(?))
        AND (SELECT count(*) FROM leads l WHERE l.platform = 'instagram_login'
          AND l.platform_user_id = i.from_id) = 1)
      OR (coalesce(i.lead_id, '') = '' AND coalesce(i.from_id, '') = ''
        AND lower(trim(i.username)) IN (SELECT value FROM json_each(?))
        AND (SELECT count(*) FROM leads l WHERE l.platform = 'instagram_login'
          AND lower(trim(l.name)) = lower(trim(i.username))) = 1)
      ORDER BY i.created_at, i.id`).bind(JSON.stringify(ids), JSON.stringify(userIds), JSON.stringify(names)).all();
    const byUser = new Map(leads.filter(lead => lead.platform_user_id).map(lead => [lead.platform_user_id, lead.id]));
    const byName = new Map(leads.filter(lead => lead.name).map(lead => [lead.name.trim().toLowerCase(), lead.id]));
    const updates = leads.map(row => {
      const lead = { id: row.id, updatedAt: row.updated_at, phone: row.phone, course: row.course,
        exam: row.exam, classStage: row.class_stage, examYear: row.exam_year, stage: row.stage,
        intent: readObject(row.intent_json), notes: row.notes || "", lastIn: row.last_in, createdAt: row.created_at };
      return lead;
    });
    const updateById = new Map(updates.map(lead => [lead.id, lead]));
    for (const item of inbox.results || []) {
      const id = item.lead_id || byUser.get(item.from_id) || byName.get(String(item.username || "").trim().toLowerCase());
      const lead = updateById.get(id);
      if (!lead) continue;
      const fields = extractEnquiryFields(item.text);
      if (!lead.exam) lead.exam = fields.exam;
      if (!lead.classStage) lead.classStage = fields.classStage;
      lead.intent = { ...fields.intent, ...lead.intent };
      const at = Number(item.created_at);
      if (at > 0 && Number.isFinite(new Date(at).getTime())) {
        lead.lastIn = Math.max(lead.lastIn || 0, at);
        const note = new Date(at).toISOString() + " · Instagram " +
          (item.kind === "comment" ? "COMMENT" : "DM") + ": " + String(item.text || "").slice(0, 5000);
        if (!lead.notes.includes(note)) lead.notes = (lead.notes ? lead.notes + "\n" : "") + note;
        lead.notes = lead.notes.slice(-10000);
      }
    }
    const payload = updates.map(lead => ({ ...lead, score: leadScore(lead), updatedAt: lead.updatedAt }));
    const changed = await db.prepare(`UPDATE leads SET
      exam = json_extract(d.value, '$.exam'), class_stage = json_extract(d.value, '$.classStage'),
      intent_json = json_extract(d.value, '$.intent'), notes = json_extract(d.value, '$.notes'),
      score = json_extract(d.value, '$.score'), last_in = json_extract(d.value, '$.lastIn'),
      source = 'Instagram', updated_at = ?
      FROM json_each(?) AS d WHERE leads.id = json_extract(d.value, '$.id')
      AND leads.updated_at = json_extract(d.value, '$.updatedAt')`)
      .bind(Date.now(), JSON.stringify(payload)).run();
    if (changed.meta?.changes !== leads.length) throw new Error("Instagram backfill changed concurrently. Retry sync.");
    cursor = leads.at(-1).id;
    await saveSettings(db, key, { cursor, done: leads.length < 25 });
    if (leads.length < 25) return;
  }
}
