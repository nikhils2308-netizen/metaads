import { scoped } from "../../../lib/workspace.js";
import { requireAdmin } from "../../../lib/instagram-connect.js";
import { getInstagramAccountInsights } from "../../../lib/instagram-insights.js";
import { json, requestedAccount, safeMetaError } from "./_shared.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const force = new URL(request.url).searchParams.get("refresh") === "1";
  try {
    const result = await getInstagramAccountInsights(env, { force, account: requestedAccount(request) });
    return json(200, result);
  } catch (error) { return json(502, { error: safeMetaError(error) }); }
}
