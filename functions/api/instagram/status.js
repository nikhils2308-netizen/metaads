import { scoped } from "../../../lib/workspace.js";
import { getInstagramAccount, listInstagramAccounts, publicInstagramConnection, requireAdmin } from "../../../lib/instagram-connect.js";
import { configError, json, requestedAccount } from "./_shared.js";

// Returns every connected Instagram account plus the selected one
// (?account=<id>, else the default) as `connection` for older callers.
export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const missingConfig = configError(env);
  let rows, row;
  try {
    rows = await listInstagramAccounts(env.DB);
    const wanted = requestedAccount(request);
    row = wanted ? rows.find((item) => item.ig_user_id === wanted) || await getInstagramAccount(env.DB) : await getInstagramAccount(env.DB);
  } catch { return json(500, { error: "Could not load the Instagram connection" }); }
  return json(200, {
    missingConfig,
    connection: publicInstagramConnection(row),
    accounts: rows.map(publicInstagramConnection),
  });
}
