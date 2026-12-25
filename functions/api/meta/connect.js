import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { FEATURE_FB_LOGIN, encryptMetaToken, getMetaConnection, logMetaActivity, metaText, persistMetaConnection, publicMetaConnection, requireAdmin } from "../../../lib/meta-connect.js";
import { configError, graphGet, graphList, json } from "./_shared.js";

const VERSION = (env) => String(env.META_API_VERSION || "").trim();

async function debugToken(token, env, version) {
  const appToken = `${env.META_APP_ID}|${env.META_APP_SECRET}`;
  return graphGet(version, "debug_token", { input_token: token, access_token: appToken });
}

function scopesFrom(debug) {
  const permissions = Array.isArray(debug?.scopes) ? debug.scopes : [];
  const granular = Array.isArray(debug?.granular_scopes) ? debug.granular_scopes.map((item) => item.scope) : [];
  return [...new Set([...permissions, ...granular].filter((item) => typeof item === "string"))];
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  if (!FEATURE_FB_LOGIN(env)) return json(404, { error: "Facebook Login is disabled; this company uses its Meta System User token" });
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const missing = configError(env).filter((name) => !name.startsWith("META_SYSTEM_TOKEN"));
  if (!env.META_APP_ID) missing.push("META_APP_ID");
  if (!env.META_LOGIN_CONFIG_ID) missing.push("META_LOGIN_CONFIG_ID");
  if (missing.length) return json(503, { error: `Meta connection needs ${missing.join(", ")}` });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid Meta authorization response" }); }
  const shortToken = String(body?.accessToken || "").trim();
  if (shortToken.length < 40 || shortToken.length > 10000) return json(400, { error: "Meta did not return a valid access token" });
  const version = VERSION(env);
  try {
    const debug = (await debugToken(shortToken, env, version)).data;
    if (!debug?.is_valid || String(debug.app_id) !== String(env.META_APP_ID)) return json(401, { error: "Meta authorization could not be verified for this app" });
    const permissions = scopesFrom(debug);
    const missingPermissions = [
      "pages_show_list", "pages_read_engagement", "read_insights", "pages_manage_metadata", "pages_messaging",
      "pages_manage_ads", "leads_retrieval", "instagram_basic", "instagram_manage_insights",
      "instagram_manage_messages", "ads_read", "ads_management", "business_management",
    ].filter((permission) => !permissions.includes(permission));
    if (missingPermissions.length) return json(403, { error: `Meta did not grant all requested permissions: ${missingPermissions.join(", ")}`, missingPermissions });

    const exchanged = await graphGet(version, "oauth/access_token", {
      grant_type: "fb_exchange_token", client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, fb_exchange_token: shortToken,
    });
    const userToken = String(exchanged?.access_token || "");
    if (!userToken) return json(502, { error: "Meta did not return a long-lived user token" });
    const longDebug = (await debugToken(userToken, env, version)).data;
    if (!longDebug?.is_valid || String(longDebug.app_id) !== String(env.META_APP_ID)) return json(502, { error: "The long-lived Meta token could not be verified" });
    const [user, pageRows, adRows] = await Promise.all([
      graphGet(version, "me", { fields: "id,name", access_token: userToken }),
      graphList(version, "me/accounts", {
        fields: "id,name,access_token,instagram_business_account{id,name,username}", limit: 100, access_token: userToken,
      }),
      graphList(version, "me/adaccounts", { fields: "id,name,account_id", limit: 100, access_token: userToken }),
    ]);
    const previous = await getMetaConnection(env.DB);
    const pages = [];
    for (const row of pageRows) {
      if (!row?.id || !row?.access_token) continue;
      const id = metaText(row.id, 160);
      const ig = row.instagram_business_account;
      pages.push({
        id,
        name: metaText(row.name || id, 160),
        token: await encryptMetaToken(row.access_token, env, `meta:page:${id}`),
        instagramAccounts: ig?.id ? [{ id: metaText(ig.id, 160), name: metaText(ig.name || "", 160), username: metaText(ig.username || "", 160) }] : [],
      });
    }
    if (!pages.length) return json(422, { error: "No Facebook Pages with Page tokens were returned. Check pages_show_list access." });
    const adAccounts = (adRows || []).filter((row) => row?.id).map((row) => ({
      id: metaText(row.id, 160), name: metaText(row.name || row.account_id || row.id, 200), accountId: metaText(row.account_id || "", 80),
    }));
    const userExpiresAt = Number(longDebug.expires_at || 0) ? Number(longDebug.expires_at) * 1000
      : Number(exchanged.expires_in || 0) ? Date.now() + Number(exchanged.expires_in) * 1000 : null;
    const record = {
      schemaVersion: 1,
      userName: metaText(user?.name || "Meta business account", 160),
      userId: metaText(user?.id, 160),
      userToken: await encryptMetaToken(userToken, env, "meta:user"),
      expiresAt: userExpiresAt,
      connectedAt: Date.now(),
      permissions,
      pages,
      adAccounts,
      selected: previous?.selected || {},
    };
    if (!pages.some((page) => page.id === record.selected.pageId)) record.selected.pageId = "";
    const selectedPage = pages.find((page) => page.id === record.selected.pageId);
    if (!selectedPage?.instagramAccounts.some((item) => item.id === record.selected.instagramId)) record.selected.instagramId = "";
    if (!adAccounts.some((item) => item.id === record.selected.adAccountId)) record.selected.adAccountId = "";
    await persistMetaConnection(env.DB, record);
    await logMetaActivity(env.DB, auth.user, "meta_facebook_login_compat_connected");
    return json(200, {
      connection: publicMetaConnection(record),
      assets: {
        pages: pages.map(({ id, name, instagramAccounts }) => ({ id, name, instagramAccounts: instagramAccounts.map(({ id, name, username }) => ({ id, name, username })) })),
        adAccounts: adAccounts.map(({ id, name, accountId }) => ({ id, name, accountId })),
      },
      health: { tokenValid: true, permissions, missingPermissions: [], webhookSubscribed: false, error: "Facebook Login compatibility mode" },
    });
  } catch {
    return json(502, { error: "Meta connection failed while checking permissions or loading business assets" });
  }
}
