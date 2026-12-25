import { scoped } from "../../../lib/workspace.js";
import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getSettings, saveSettings } from "../../../lib/leads.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try { return json(200, { profile: await getSettings(env.DB, "profile") || null }); }
  catch { return json(500, { error: "Could not load the institute profile" }); }
}

export async function onRequestPut({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  try { await saveSettings(env.DB, "profile", body?.profile || {}); return json(200, { ok: true }); }
  catch { return json(500, { error: "Could not save the institute profile" }); }
}
