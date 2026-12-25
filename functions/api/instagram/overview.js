import { scoped } from "../../../lib/workspace.js";
import { requireAdmin } from "../../../lib/instagram-connect.js";
import { getInstagramOverview } from "../../../lib/instagram-overview.js";
import { json, requestedAccount, safeMetaError } from "./_shared.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const params = new URL(request.url).searchParams;
  const days = [7, 14, 28].includes(Number(params.get("days"))) ? Number(params.get("days")) : 7;
  try { return json(200, await getInstagramOverview(env, { account: requestedAccount(request), days, force: params.get("refresh") === "1" })); }
  catch (error) { return json(502, { error: safeMetaError(error) }); }
}
