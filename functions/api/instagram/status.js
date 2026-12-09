import { getInstagramAccount, publicInstagramConnection, requireAdmin } from "../../../lib/instagram-connect.js";
import { refreshInstagramTokens } from "../../../lib/instagram-refresh.js";
import { configError, json } from "./_shared.js";

export async function onRequestGet({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const missingConfig = configError(env);
  let row;
  try { row = await getInstagramAccount(env.DB); }
  catch { return json(500, { error: "Could not load the Instagram connection" }); }
  if (row?.ig_user_id) {
    try { await refreshInstagramTokens(env); row = await getInstagramAccount(env.DB); }
    catch { /* Refresh is best-effort; status still reflects the stored record. */ }
  }
  return json(200, { missingConfig, connection: publicInstagramConnection(row) });
}
