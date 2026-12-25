import { scoped } from "../../../lib/workspace.js";
import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getLead, saveLead } from "../../../lib/leads.js";

const ORDER = ["new", "qualified", "booked", "counselled", "admitted", "paid"];
const phoneKey = (value) => { const d = String(value || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
const emailKey = (value) => String(value || "").trim().toLowerCase();

export function combineLeads(keep, other) {
  const out = { ...keep };
  for (const key of ["name", "phone", "email", "course", "exam", "classStage", "examYear", "mode", "city", "source", "campaign", "ad_id", "adset_id", "form_id"]) {
    if (!out[key]) out[key] = other[key] || "";
  }
  if (keep.stage === "lost" && other.stage !== "lost") { out.stage = other.stage; out.lostReason = ""; out.lostFrom = null; }
  else if (keep.stage !== "lost" && ORDER.indexOf(other.stage) > ORDER.indexOf(keep.stage)) out.stage = other.stage;
  const a = keep.fee || {}, b = other.fee || {};
  out.fee = { total: Math.max(+a.total || 0, +b.total || 0), paid: (+a.paid || 0) + (+b.paid || 0), payments: [...(a.payments || []), ...(b.payments || [])] };
  out.intent = { ...(other.intent || {}), ...Object.fromEntries(Object.entries(keep.intent || {}).filter(([, v]) => v)) };
  out.notes = [keep.notes, other.notes && other.notes !== keep.notes ? other.notes : ""].filter(Boolean).join("\n---\n");
  out.createdAt = Math.min(keep.createdAt || Infinity, other.createdAt || Infinity);
  if (!Number.isFinite(out.createdAt)) out.createdAt = Date.now();
  for (const key of ["lastIn", "lastOut", "lastInboundAt"]) out[key] = Math.max(+keep[key] || 0, +other[key] || 0);
  out.counselAt = keep.counselAt || other.counselAt || null;
  out.firstReplySec = keep.firstReplySec ?? other.firstReplySec ?? null;
  out.score = Math.max(+keep.score || 0, +other.score || 0);
  out.metadata = { ...(other.metadata || {}), ...(keep.metadata || {}) };
  const logs = new Map();
  for (const event of [...(other.fuLog || []), ...(keep.fuLog || [])]) logs.set(`${event.key}|${event.at}`, event);
  out.fuLog = [...logs.values()].slice(-100);
  out.messages = [];
  return out;
}

// Joins two enquiries from the same person: details are combined, the whole conversation moves across, then the extra record goes.
export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const ids = [body?.keepId, body?.removeId].map((id) => String(id || "").slice(0, 160));
  if (!ids[0] || !ids[1] || ids[0] === ids[1]) return json(400, { error: "Choose two different leads" });
  try {
    let [keep, other] = await Promise.all(ids.map((id) => getLead(env.DB, id)));
    if (!keep || !other) return json(404, { error: "Lead not found" });
    const samePhone = phoneKey(keep.phone) && phoneKey(keep.phone) === phoneKey(other.phone);
    const sameEmail = emailKey(keep.email) && emailKey(keep.email) === emailKey(other.email);
    if (!samePhone && !sameEmail) return json(409, { error: "These leads do not share a phone number or email" });
    if (keep.platformUserId && other.platformUserId) return json(409, { error: "Both leads have their own social chat, so they stay separate" });
    if (other.platformUserId) [keep, other] = [other, keep]; // the record linked to a social chat must survive
    await saveLead(env.DB, keep.id, combineLeads(keep, other));
    await env.DB.batch([
      env.DB.prepare("UPDATE OR IGNORE messages SET lead_id = ? WHERE lead_id = ?").bind(keep.id, other.id),
      env.DB.prepare("UPDATE OR IGNORE followup_log SET lead_id = ? WHERE lead_id = ?").bind(keep.id, other.id),
      env.DB.prepare("UPDATE ig_inbox SET lead_id = ? WHERE lead_id = ?").bind(keep.id, other.id),
      env.DB.prepare("DELETE FROM leads WHERE id = ?").bind(other.id),
    ]);
    return json(200, { ok: true, id: keep.id, removedId: other.id });
  } catch { return json(500, { error: "Could not merge the leads" }); }
}
