const STAGES = new Set(["new", "qualified", "booked", "counselled", "admitted", "paid", "lost"]);
const text = (value, limit = 2000) => String(value ?? "").slice(0, limit);
const number = (value, fallback = 0) => Number.isFinite(+value) ? Math.trunc(+value) : fallback;
const object = (value, fallback = {}) => value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
const json = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };

export function leadFromRow(row, messages = []) {
  return {
    id: row.id, name: row.name, phone: row.phone, email: row.email, course: row.course, exam: row.exam,
    classStage: row.class_stage, examYear: row.exam_year, mode: row.mode, city: row.city, source: row.source,
    stage: row.stage, score: row.score, fee: json(row.fee_json, {}), intent: json(row.intent_json, {}), lang: row.lang,
    notes: row.notes, createdAt: row.created_at, updatedAt: row.updated_at, lastIn: row.last_in,
    lastOut: row.last_out, counselAt: row.counsel_at, firstReplySec: row.first_reply_sec,
    lostReason: row.lost_reason, lostFrom: row.lost_from, platform: row.platform,
    externalId: row.external_id, platformUserId: row.platform_user_id, platformPageId: row.platform_page_id,
    lastInboundAt: row.last_inbound_at, ad_id: row.ad_id, adset_id: row.adset_id || "", form_id: row.form_id, campaign: row.campaign,
    metadata: json(row.metadata_json, {}), fuLog: json(row.fu_log_json, []), messages,
  };
}

export async function getLead(db, id) {
  const row = await db.prepare("SELECT * FROM leads WHERE id = ? LIMIT 1").bind(id).first();
  if (!row) return null;
  const result = await db.prepare(`SELECT id, client_key, platform_message_id, dir, text, by, at, platform, status, metadata_json
    FROM messages WHERE lead_id = ? ORDER BY at DESC, id DESC LIMIT 80`).bind(id).all();
  const messages = (result.results || []).reverse().map((m) => ({
    id: m.id, clientKey: m.client_key, platformMessageId: m.platform_message_id, dir: m.dir, t: m.text,
    by: m.by, at: m.at, platform: m.platform, status: m.status, metadata: json(m.metadata_json, {}),
  }));
  return leadFromRow(row, messages);
}

async function messageKey(leadId, message) {
  const explicit = message.clientKey || message.client_key || message.platformMessageId || message.platform_message_id || message.id;
  if (explicit) return text(explicit, 240);
  const bytes = new TextEncoder().encode(`${leadId}\n${message.dir}\n${number(message.at)}\n${text(message.t, 10000)}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function saveLead(db, id, input, { insertOnly = false } = {}) {
  const lead = input && typeof input === "object" ? input : {};
  const stage = STAGES.has(lead.stage) ? lead.stage : "new";
  const now = Date.now();
  const conflictUpdate = insertOnly ? "" : `ON CONFLICT(id) DO UPDATE SET name=excluded.name, phone=excluded.phone, email=excluded.email,
    course=excluded.course, exam=excluded.exam, class_stage=excluded.class_stage, exam_year=excluded.exam_year,
    mode=excluded.mode, city=excluded.city, source=excluded.source, stage=excluded.stage, score=excluded.score,
    fee_json=excluded.fee_json, intent_json=excluded.intent_json, lang=excluded.lang, notes=excluded.notes,
    updated_at=excluded.updated_at, last_in=excluded.last_in, last_out=excluded.last_out,
    counsel_at=excluded.counsel_at, first_reply_sec=excluded.first_reply_sec, lost_reason=excluded.lost_reason,
    lost_from=excluded.lost_from, platform=excluded.platform, external_id=excluded.external_id,
    platform_user_id=excluded.platform_user_id, platform_page_id=excluded.platform_page_id,
    last_inbound_at=excluded.last_inbound_at, ad_id=excluded.ad_id, adset_id=excluded.adset_id, form_id=excluded.form_id,
    campaign=excluded.campaign, metadata_json=excluded.metadata_json, fu_log_json=excluded.fu_log_json`;
  const statement = db.prepare(`${insertOnly ? "INSERT OR IGNORE" : "INSERT"} INTO leads (
    id, name, phone, email, course, exam, class_stage, exam_year, mode, city, source, stage, score,
    fee_json, intent_json, lang, notes, created_at, updated_at, last_in, last_out, counsel_at,
    first_reply_sec, lost_reason, lost_from, platform, external_id, platform_user_id, platform_page_id,
    last_inbound_at, ad_id, adset_id, form_id, campaign, metadata_json, fu_log_json
  ) VALUES (${Array(36).fill("?").join(",")})
  ${conflictUpdate}`)
    .bind(
      text(id, 160), text(lead.name, 160), text(lead.phone, 80), text(lead.email, 254), text(lead.course, 200),
      text(lead.exam, 100), text(lead.classStage, 100), text(lead.examYear, 40), text(lead.mode, 160), text(lead.city, 160),
      text(lead.source, 100), stage, Math.max(0, Math.min(100, number(lead.score))), JSON.stringify(object(lead.fee)),
      JSON.stringify(object(lead.intent)), text(lead.lang || "en", 8), text(lead.notes, 10000),
      number(lead.createdAt, now), now, number(lead.lastIn), number(lead.lastOut), lead.counselAt == null ? null : number(lead.counselAt),
      lead.firstReplySec == null ? null : number(lead.firstReplySec), text(lead.lostReason, 300), lead.lostFrom ? text(lead.lostFrom, 40) : null,
      text(lead.platform, 40), lead.externalId ? text(lead.externalId, 300) : null, lead.platformUserId ? text(lead.platformUserId, 160) : null,
      lead.platformPageId ? text(lead.platformPageId, 160) : null, number(lead.lastInboundAt), text(lead.ad_id || lead.adId, 160),
      text(lead.adset_id || lead.adsetId, 160), text(lead.form_id || lead.formId, 160), text(lead.campaign, 300), JSON.stringify(object(lead.metadata)),
      JSON.stringify(Array.isArray(lead.fuLog) ? lead.fuLog.slice(-100) : []),
    );
  const messageStatements = [];
  const followupStatements = [];
  for (const message of (Array.isArray(lead.messages) ? lead.messages.slice(-80) : [])) {
    if (!message || !["in", "out"].includes(message.dir)) continue;
    const clientKey = await messageKey(id, message);
    messageStatements.push(db.prepare(`INSERT OR IGNORE INTO messages
      (id, lead_id, client_key, platform_message_id, dir, text, by, at, platform, status, metadata_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), id, clientKey, message.platformMessageId || message.platform_message_id || null,
        message.dir, text(message.t, 10000), text(message.by, 120), number(message.at, now),
        text(message.platform || lead.platform, 40), text(message.status || "logged", 40), JSON.stringify(object(message.metadata))));
  }
  for (const followup of (Array.isArray(lead.fuLog) ? lead.fuLog.slice(-100) : [])) {
    if (!followup?.key || !followup?.at) continue;
    followupStatements.push(db.prepare(`INSERT OR IGNORE INTO followup_log (id, lead_id, followup_key, status, at, text)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(crypto.randomUUID(), id, text(followup.key, 120), text(followup.status, 40), number(followup.at), text(followup.text, 5000)));
  }
  const [leadResult] = await db.batch([statement]);
  if (insertOnly && !leadResult.meta?.changes) return false;
  if (messageStatements.length) await db.batch(messageStatements);
  if (followupStatements.length) await db.batch(followupStatements);
  return true;
}

export async function getSettings(db, key) {
  const row = await db.prepare("SELECT value_json FROM settings WHERE key = ? LIMIT 1").bind(key).first();
  return row ? json(row.value_json, {}) : null;
}

export async function saveSettings(db, key, value) {
  await db.prepare(`INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`)
    .bind(key, JSON.stringify(object(value)), Date.now()).run();
}
