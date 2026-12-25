// Public enquiry form (/enquiry). No sign-in: students use it from a link or a printed QR code.
import { isSameOrigin, json } from "../../lib/verify.js";
import { spaceByNumber } from "../../lib/workspace.js";
import { getSettings } from "../../lib/leads.js";
import { clean, hasRecentContact, insertExternalLead } from "./webhooks/_shared.js";

const SOURCES = { web: "Website form", walkin: "Walk-in", seminar: "School seminar", referral: "Referral" };
const WINDOW = 10 * 60 * 1000;
const hits = new Map();

const spaceOf = (request, env) => spaceByNumber(env, new URL(request.url).searchParams.get("s"));

export async function onRequestGet({ request, env }) {
  env = await spaceOf(request, env);
  if (!env?.DB) return json(503, { error: "The form is not available right now" });
  try {
    const profile = await getSettings(env.DB, "profile") || {};
    return json(200, {
      name: clean(profile.name, 160), city: clean(profile.city, 160),
      courses: (Array.isArray(profile.courses) ? profile.courses : []).map((course) => clean(course?.name, 200)).filter(Boolean).slice(0, 40),
    });
  } catch { return json(500, { error: "The form is not available right now" }); }
}

export async function pickCounsellor(db, team) {
  const names = (Array.isArray(team) ? team : []).map((name) => clean(name, 80)).filter(Boolean);
  if (!names.length) return "";
  const result = await db.prepare(`SELECT json_extract(metadata_json, '$.counsellor') AS name, COUNT(*) AS count FROM leads
    WHERE stage NOT IN ('lost','paid') GROUP BY name`).all();
  const load = new Map((result.results || []).map((row) => [row.name, row.count]));
  return names.reduce((best, name) => ((load.get(name) || 0) < (load.get(best) || 0) ? name : best), names[0]);
}

export async function onRequestPost({ request, env }) {
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  env = await spaceOf(request, env);
  if (!env?.DB) return json(503, { error: "The form is not available right now" });
  const raw = await request.text();
  if (raw.length > 8000) return json(413, { error: "The form is too long" });
  let body;
  try { body = JSON.parse(raw); } catch { return json(400, { error: "Please check the form and try again" }); }
  if (clean(body?.website, 200)) return json(200, { ok: true }); // hidden field that only bots fill in
  const name = clean(body?.name, 160), phone = clean(body?.phone, 40), digits = phone.replace(/\D/g, "");
  if (!name) return json(400, { error: "Please enter the student's name" });
  if (digits.length < 10 || digits.length > 15) return json(400, { error: "Please enter a valid phone number" });
  if (body?.consent !== true) return json(400, { error: "Please agree to be contacted" });

  const now = Date.now(), ip = request.headers.get("cf-connecting-ip") || "unknown";
  const recent = (hits.get(ip) || []).filter((at) => now - at < WINDOW);
  if (recent.length >= 20) return json(429, { error: "Too many enquiries from here. Please try again in a few minutes" });
  if (hits.size > 5000) hits.clear();
  hits.set(ip, [...recent, now]);
  try {
    const flood = await env.DB.prepare("SELECT COUNT(*) AS count FROM leads INDEXED BY leads_created_id WHERE created_at >= ? AND platform = 'enquiry_form'")
      .bind(now - WINDOW).first();
    if ((flood?.count || 0) >= 200) return json(429, { error: "We are receiving many enquiries. Please try again in a few minutes" });
    if (await hasRecentContact(env.DB, { phone })) return json(200, { ok: true });
    const profile = await getSettings(env.DB, "profile") || {};
    const counsellor = await pickCounsellor(env.DB, profile.team);
    await insertExternalLead(env.DB, "enquiry_form", crypto.randomUUID(), {
      name, phone, email: clean(body?.email, 254).toLowerCase(), course: clean(body?.course, 200), classStage: clean(body?.classStage, 100),
      city: clean(body?.city, 160), source: SOURCES[body?.src] || SOURCES.web, stage: "new", score: 0,
      lang: body?.lang === "ta" ? "ta" : "en", notes: clean(body?.message, 1000),
      intent: { counselling: body?.counselling === true }, createdAt: now, lastIn: now,
      metadata: { consentAt: now, ...(counsellor ? { counsellor } : {}) },
    });
    return json(201, { ok: true });
  } catch { return json(500, { error: "Could not send your enquiry. Please try again" }); }
}
