import { decryptMetaToken, getMetaConnection, publicMetaConnection, requireAdmin } from "../../../lib/meta-connect.js";
import { configError, graphGet, graphList, json, metaVersion, safeMetaError } from "./_shared.js";

const REQUIRED = ["pages_show_list", "pages_read_engagement", "pages_manage_metadata", "pages_messaging", "pages_manage_ads", "leads_retrieval", "instagram_basic", "instagram_manage_messages", "ads_read", "ads_management", "business_management"];

export async function onRequestGet({ request, env }) {
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let record;
  try { record = await getMetaConnection(env.DB); }
  catch { return json(500, { error: "Could not load Meta connection settings" }); }
  const response = {
    featureFbLogin: String(env.FEATURE_FB_LOGIN || "").toLowerCase() === "true",
    appId: String(env.FEATURE_FB_LOGIN || "").toLowerCase() === "true" ? env.META_APP_ID || "" : "",
    loginConfigId: String(env.FEATURE_FB_LOGIN || "").toLowerCase() === "true" ? env.META_LOGIN_CONFIG_ID || "" : "",
    apiVersion: metaVersion(env),
    missingConfig: configError(env),
    connection: publicMetaConnection(record),
    assets: { pages: [], adAccounts: [], directInstagram: null },
    health: { tokenValid: false, permissions: [], missingPermissions: REQUIRED, webhookSubscribed: false, error: "" },
  };
  if (response.featureFbLogin) {
    if (!env.META_APP_ID) response.missingConfig.push("META_APP_ID");
    if (!env.META_LOGIN_CONFIG_ID) response.missingConfig.push("META_LOGIN_CONFIG_ID");
  }
  try {
    const direct = await env.DB.prepare("SELECT ig_user_id, username, account_type FROM instagram_accounts ORDER BY connected_at DESC LIMIT 1").first();
    if (direct?.ig_user_id) response.assets.directInstagram = { id: String(direct.ig_user_id), name: String(direct.username || direct.ig_user_id).slice(0, 160), username: String(direct.username || "").slice(0, 160), accountType: String(direct.account_type || "").slice(0, 40), direct: true };
  } catch { /* direct Instagram connection is optional */ }
  if (response.missingConfig.length) {
    if (response.featureFbLogin && response.missingConfig.length === 1 && response.missingConfig[0] === "META_SYSTEM_TOKEN" && record?.userToken && Array.isArray(record.pages)) {
      try {
        const legacyToken = await decryptMetaToken(record.userToken, env, "meta:user");
        const [me, permissionResult] = await Promise.all([
          graphGet(metaVersion(env), "me", { fields: "id,name", access_token: legacyToken }),
          graphGet(metaVersion(env), "me/permissions", { access_token: legacyToken }),
        ]);
        const permissions = (permissionResult.data || []).filter((item) => item?.status === "granted").map((item) => String(item.permission));
        response.missingConfig = [];
        response.health = { tokenValid: !!me?.id, permissions, missingPermissions: REQUIRED.filter((permission) => !permissions.includes(permission)), webhookSubscribed: false, error: "Facebook Login compatibility mode" };
        response.assets.pages = record.pages.map(({ id, name, instagramAccounts = [] }) => ({ id, name, instagramAccounts }));
        response.assets.adAccounts = (record.adAccounts || []).map(({ id, name, accountId }) => ({ id, name, accountId }));
      } catch (error) { response.health.error = safeMetaError(error); }
      return json(200, response);
    }
    if (response.assets.directInstagram) {
      response.connection = {
        connected: true, systemUser: false,
        selected: { pageId: "", pageName: "", instagramId: response.assets.directInstagram.id,
          instagramName: response.assets.directInstagram.username, adAccountId: "", adAccountName: "", adAccountNumber: "", adAccountCurrency: "" },
      };
    }
    response.health.error = `Meta setup is incomplete: ${response.missingConfig.join(", ")}`;
    return json(200, response);
  }
  try {
    const version = metaVersion(env);
    const me = await graphGet(version, "me", { fields: "id,name", access_token: env.META_SYSTEM_TOKEN });
    const [permissionResult, pageRows, adRows] = await Promise.all([
      graphGet(version, "me/permissions", { access_token: env.META_SYSTEM_TOKEN }).catch((error) => ({ error })),
      graphList(version, "me/accounts", { fields: "id,name,access_token,instagram_business_account{id,name,username}", limit: 100, access_token: env.META_SYSTEM_TOKEN }, 500).catch((error) => ({ error })),
      graphList(version, "me/adaccounts", { fields: "id,name,account_id,currency", limit: 100, access_token: env.META_SYSTEM_TOKEN }, 500).catch((error) => ({ error })),
    ]);
    const permissions = (permissionResult?.data || []).filter((item) => item?.status === "granted").map((item) => String(item.permission));
    const missingPermissions = REQUIRED.filter((permission) => !permissions.includes(permission));
    response.health = { tokenValid: !!me?.id, permissions, missingPermissions, webhookSubscribed: false, error: "" };
    if (permissionResult?.error) response.health.permissionsError = `Could not read granted permissions: ${safeMetaError(permissionResult.error)}`;
    if (pageRows?.error) response.health.error = `Could not list Pages: ${safeMetaError(pageRows.error)}`;
    if (adRows?.error) response.health.adAccountError = `Could not list ad accounts: ${safeMetaError(adRows.error)}`;
    response.assets.pages = (Array.isArray(pageRows) ? pageRows : []).filter((page) => page?.id && page?.access_token).map((page) => ({
      id: String(page.id), name: String(page.name || page.id).slice(0, 160),
      instagramAccounts: page.instagram_business_account?.id ? [{
        id: String(page.instagram_business_account.id), name: String(page.instagram_business_account.name || "").slice(0, 160), username: String(page.instagram_business_account.username || "").slice(0, 160),
      }] : [],
    }));
    response.assets.adAccounts = (Array.isArray(adRows) ? adRows : []).filter((account) => account?.id).map((account) => ({ id: String(account.id), name: String(account.name || account.account_id || account.id).slice(0, 200), accountId: String(account.account_id || "").slice(0, 80), currency: String(account.currency || "").slice(0, 3) }));
    response.health.systemUser = String(me?.name || "System User").slice(0, 160);
    const savedPage = response.assets.pages.find((page) => page.id === record?.selected?.pageId);
    const storedPage = record?.page?.id === record?.selected?.pageId ? record.page : null;
    if (savedPage?.id && (savedPage && (storedPage?.token || pageRows.find((page) => String(page.id) === savedPage.id)?.access_token))) {
      const pageToken = storedPage?.token
        ? await decryptMetaToken(storedPage.token, env, `meta:page:${savedPage.id}`)
        : pageRows.find((page) => String(page.id) === savedPage.id).access_token;
      try {
        const subscribed = await graphGet(version, `${savedPage.id}/subscribed_apps`, { access_token: pageToken });
        const item = (subscribed.data || []).find((row) => String(row.id) === String(env.META_APP_ID || "")) || subscribed.data?.[0];
        const fields = Array.isArray(item?.subscribed_fields) ? item.subscribed_fields : [];
        response.health.webhookSubscribed = ["leadgen", "messages", "messaging_postbacks"].every((field) => fields.includes(field));
        response.health.webhookFields = fields;
      } catch (error) { response.health.webhookError = safeMetaError(error); }
    }
  } catch (error) {
    response.health = { tokenValid: false, permissions: [], missingPermissions: REQUIRED, webhookSubscribed: false, error: safeMetaError(error) };
  }
  return json(200, response);
}
