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

// Resume in bounded pages so an interrupted sync can safely continue.
export async function backfillInstagramEnquiries(db) {
  const key = "instagram_enquiry_backfill_v1";
  const state = await getSettings(db, key) || {};
  if (state.done) return;
  await db.prepare("UPDATE leads SET source = 'Instagram' WHERE platform = 'instagram_login' AND source <> 'Instagram'").run();
  const page = await db.prepare(`SELECT i.id, i.kind, i.text, i.created_at, i.lead_id
    FROM ig_inbox i JOIN leads l ON l.id = i.lead_id
    WHERE l.platform = 'instagram_login' AND i.id > ? ORDER BY i.id LIMIT 50`)
    .bind(state.cursor || "").all();
  const rows = page.results || [];
  for (const row of rows) {
    await enrichInstagramLead(db, row.lead_id, { id: row.id, kind: row.kind, text: row.text, createdAt: row.created_at });
  }
  await saveSettings(db, key, { cursor: rows.at(-1)?.id || state.cursor || "", done: rows.length < 50 });
}
