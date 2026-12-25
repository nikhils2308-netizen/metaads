import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { logMetaActivity, requireAdmin } from "../../../lib/meta-connect.js";
import { createPausedAd, readDraft } from "../../../lib/meta-ad-draft.js";
import { json, safeMetaError } from "./_shared.js";

// Creates a paused ad from an Instagram post. There is no endpoint that starts one.
export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    const made = await createPausedAd(env, readDraft(await request.json().catch(() => ({}))));
    await logMetaActivity(env.DB, auth.user, "ad_draft_created", made.campaign);
    return json(200, { ok: true, ...made });
  } catch (error) { return json(error?.status || 502, { error: safeMetaError(error) }); }
}
