import { isSameOrigin } from "../../../lib/verify.js";
import { requireAdmin } from "../../../lib/meta-connect.js";
import { syncMetaAnalytics } from "../../../lib/meta-analytics.js";
import { json, safeMetaError } from "./_shared.js";

export async function onRequestPost({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  try { return json(200, { ok: true, ...(await syncMetaAnalytics(env)) }); }
  catch (error) { return json(502, { error: safeMetaError(error) }); }
}
