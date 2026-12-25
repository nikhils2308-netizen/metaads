import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { decryptInstagramToken, deleteInstagramAccount, getConnectedInstagram, listInstagramAccounts, logInstagramActivity, requireAdmin } from "../../../lib/instagram-connect.js";
import { igRequest, json, metaVersion } from "./_shared.js";

// Disconnects one Instagram account (body {account:"<ig user id>"}; without
// it, the default account). The Meta permission is revoked only when no other
// connected account still uses the same token, so siblings keep working.
export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const wanted = /^[0-9]{1,40}$/.test(String(body?.account || "")) ? String(body.account) : "";
  const connected = await getConnectedInstagram(env.DB, env, wanted || undefined);
  if (!connected) return json(200, { ok: true });
  let shared = false;
  for (const row of await listInstagramAccounts(env.DB)) {
    if (row.ig_user_id === connected.igUserId) continue;
    const token = await decryptInstagramToken(row.access_token_enc, env, row.ig_user_id).catch(() => "");
    if (token && token === connected.token) { shared = true; break; }
  }
  if (!shared) {
    try { await igRequest(metaVersion(env), `${encodeURIComponent(connected.igUserId)}/permissions`, { access_token: connected.token }, "DELETE"); }
    catch { /* Best-effort revoke; the stored token is removed regardless. */ }
  }
  await deleteInstagramAccount(env.DB, connected.igUserId);
  await logInstagramActivity(env.DB, auth.user, "instagram_disconnected", connected.igUserId);
  return json(200, { ok: true, disconnected: connected.igUserId });
}
