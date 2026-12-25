import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { getSelectedMeta, logMetaActivity, requireAdmin } from "../../../lib/meta-connect.js";
import { syncMetaAnalytics } from "../../../lib/meta-analytics.js";
import { json, safeMetaError } from "./_shared.js";

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  try {
    const result = await syncMetaAnalytics(env);
    const connection = await getSelectedMeta(env.DB, env);
    await logMetaActivity(env.DB, auth.user, "meta_analytics_refreshed", connection?.selected?.instagramId || "");
    return json(200, { ok: true, ...result });
  }
  catch (error) { return json(502, { error: safeMetaError(error) }); }
}
