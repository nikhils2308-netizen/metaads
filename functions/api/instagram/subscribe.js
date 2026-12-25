import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { getConnectedInstagram, logInstagramActivity, requireAdmin } from "../../../lib/instagram-connect.js";
import { igRequest, json, metaVersion, requestedAccount, safeMetaError, subscribeInstagramWebhooks } from "./_shared.js";

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const wanted = /^[0-9]{1,40}$/.test(String(body?.account || "")) ? String(body.account) : requestedAccount(request);
  const connected = await getConnectedInstagram(env.DB, env, wanted || undefined);
  if (!connected) return json(409, { error: "Connect an Instagram account before subscribing webhooks" });
  if (!/^v\d+\.\d+$/.test(metaVersion(env))) return json(503, { error: "META_API_VERSION is not configured" });
  try {
    const record = await subscribeInstagramWebhooks(env, connected.igUserId, connected.token);
    await logInstagramActivity(env.DB, auth.user, "instagram_webhooks_subscribed", connected.igUserId);
    return json(200, { ok: true, ...record });
  } catch (error) {
    await logInstagramActivity(env.DB, auth.user, "instagram_webhooks_subscribe_failed", `${connected.igUserId}: ${safeMetaError(error)}`.slice(0, 160));
    return json(502, { error: safeMetaError(error) });
  }
}

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const connected = await getConnectedInstagram(env.DB, env, requestedAccount(request) || undefined);
  if (!connected) return json(200, { subscribed: false, fields: [] });
  if (!/^v\d+\.\d+$/.test(metaVersion(env))) return json(503, { error: "META_API_VERSION is not configured" });
  try {
    const result = await igRequest(metaVersion(env), `${encodeURIComponent(connected.igUserId)}/subscribed_apps`, { access_token: connected.token }, "GET");
    const entry = Array.isArray(result?.data) ? result.data[0] : null;
    const fields = Array.isArray(entry?.subscribed_fields) ? entry.subscribed_fields : [];
    return json(200, { subscribed: fields.length > 0, fields });
  } catch (error) {
    return json(502, { error: safeMetaError(error) });
  }
}
