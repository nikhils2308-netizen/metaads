import { json } from "../../../lib/verify.js";
import { saveLead } from "../../../lib/leads.js";

export { json };

export function safeEqual(left, right) {
  const a = new TextEncoder().encode(String(left || ""));
  const b = new TextEncoder().encode(String(right || ""));
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

export const clean = (value, limit = 300) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);

export async function insertExternalLead(db, platform, externalId, lead) {
  const normalizedId = clean(externalId, 300);
  if (!normalizedId) throw new Error("A source lead identifier is required");
  const id = `${platform}:${normalizedId}`.slice(0, 160);
  await saveLead(db, id, {
    ...lead,
    id,
    platform,
    externalId: normalizedId,
    createdAt: Number(lead.createdAt) || Date.now(),
  });
  return id;
}

export async function hasRecentContact(db, { email = "", phone = "" }) {
  const normalizedEmail = clean(email, 254).toLowerCase();
  const normalizedPhone = clean(phone, 80).replace(/\D/g, "").slice(-15);
  if (!normalizedEmail && normalizedPhone.length < 7) return false;
  const cutoff = Date.now() - 10 * 60 * 1000;
  const row = await db.prepare(`SELECT id FROM leads INDEXED BY leads_created_id
    WHERE created_at >= ? AND ( (? <> '' AND lower(email) = ?) OR (? <> '' AND replace(replace(replace(replace(replace(phone,' ',''),'-',''),'+',''),'(',''),')','') = ?) )
    LIMIT 1`).bind(cutoff, normalizedEmail, normalizedEmail, normalizedPhone, normalizedPhone).first();
  return !!row;
}
