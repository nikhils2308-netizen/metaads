import { scoped } from "../../../lib/workspace.js";
import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { requestedAccount } from "./_shared.js";
import { getSettings } from "../../../lib/leads.js";
import { runInstagramSync } from "../../../lib/instagram-sync.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    const stats = await getSettings(env.DB, "instagram_sync");
    return json(200, stats || { lastSyncAt: 0, newLeads: 0, updatedLeads: 0, comments: 0, dms: 0, errors: [] });
  } catch { return json(500, { error: "Could not load the Instagram sync status" }); }
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    const stats = await runInstagramSync(env, { actor: user, account: requestedAccount(request) });
    return json(200, stats);
  } catch (error) {
    return json(502, { error: error.message || "Instagram sync failed" });
  }
}
