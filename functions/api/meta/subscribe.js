import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { getMetaConnection, getSelectedMeta, logMetaActivity, persistMetaConnection, requireAdmin } from "../../../lib/meta-connect.js";
import { graphRequest, json, metaVersion, safeMetaError } from "./_shared.js";

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const connection = await getSelectedMeta(env.DB, env);
  if (!connection?.pageToken) return json(409, { error: "Select a Facebook Page before subscribing its webhooks" });
  if (!/^v\d+\.\d+$/.test(metaVersion(env))) return json(503, { error: "META_API_VERSION is not configured" });
  try {
    const fields = "leadgen,messages,messaging_postbacks";
    const result = await graphRequest(metaVersion(env), `${connection.page.id}/subscribed_apps`, { subscribed_fields: fields, access_token: connection.pageToken }, "POST");
    if (result.success === false) return json(502, { error: "Meta did not confirm the Page webhook subscription" });
    const record = await getMetaConnection(env.DB);
    record.webhookSubscribedAt = Date.now();
    record.webhookFields = fields.split(",");
    await persistMetaConnection(env.DB, record);
    await logMetaActivity(env.DB, auth.user, "meta_webhooks_subscribed", connection.page.id);
    return json(200, { ok: true, webhookFields: record.webhookFields, subscribedAt: record.webhookSubscribedAt });
  } catch (error) { return json(502, { error: safeMetaError(error) }); }
}
