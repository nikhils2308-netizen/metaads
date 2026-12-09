import { isSameOrigin } from "../../../lib/verify.js";
import { deleteInstagramAccount, getConnectedInstagram, logInstagramActivity, requireAdmin } from "../../../lib/instagram-connect.js";
import { igRequest, json, metaVersion } from "./_shared.js";

export async function onRequestPost({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const connected = await getConnectedInstagram(env.DB, env);
  if (!connected) return json(200, { ok: true });
  try { await igRequest(metaVersion(env), `${encodeURIComponent(connected.igUserId)}/permissions`, { access_token: connected.token }, "DELETE"); }
  catch { /* Best-effort revoke; the stored token is removed regardless. */ }
  await deleteInstagramAccount(env.DB, connected.igUserId);
  await logInstagramActivity(env.DB, auth.user, "instagram_disconnected", connected.igUserId);
  return json(200, { ok: true });
}
