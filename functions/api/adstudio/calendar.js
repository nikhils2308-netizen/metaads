import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getSettings, saveSettings } from "../../../lib/leads.js";

const clean = (value, limit = 1200) => String(value ?? "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, " ").trim().slice(0, limit);

export async function onRequestGet({ request, env }) {
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try { return json(200, { calendar: await getSettings(env.DB, "instagram_content_calendar") || null }); }
  catch { return json(500, { error: "Could not load the Instagram content calendar" }); }
}

export async function onRequestPut({ request, env }) {
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  if (!Array.isArray(body?.items) || body.items.length > 20) return json(400, { error: "A calendar can contain up to 20 posts" });
  const items = body.items.map((item) => ({
    id: clean(item?.id, 80), date: clean(item?.date, 20), pillar: clean(item?.pillar, 80),
    format: clean(item?.format, 40), topic: clean(item?.topic, 300), caption: clean(item?.caption, 1200),
    visual: clean(item?.visual, 500), cta: clean(item?.cta, 240), status: ["idea", "drafted", "posted"].includes(item?.status) ? item.status : "idea",
  }));
  if (items.some((item) => !item.id || !item.date || !item.topic || !item.caption)) return json(400, { error: "Each calendar item needs an id, date, topic, and caption" });
  const calendar = { items, language: clean(body.language, 12), updatedAt: Date.now() };
  try { await saveSettings(env.DB, "instagram_content_calendar", calendar); return json(200, { calendar }); }
  catch { return json(500, { error: "Could not save the Instagram content calendar" }); }
}
