import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { decryptMetaToken, encryptMetaToken, getMetaConnection, logMetaActivity, metaText, persistMetaConnection, publicMetaConnection, requireAdmin } from "../../../lib/meta-connect.js";
import { graphList, json, metaVersion, safeMetaError } from "./_shared.js";

export async function onRequestPut({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  if (!/^[0-9a-f]{64}$/i.test(String(env.TOKEN_ENC_KEY || "").trim()) || !/^v\d+\.\d+$/.test(metaVersion(env))) return json(503, { error: "Configure a 64-character hexadecimal TOKEN_ENC_KEY and META_API_VERSION first" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid Meta asset selection" }); }
  const pageId = String(body?.pageId || "").trim();
  const instagramId = String(body?.instagramId || "").trim();
  const adAccountId = String(body?.adAccountId || "").trim();
  if (!pageId || !instagramId || !adAccountId) return json(400, { error: "Choose one Page, Instagram account, and ad account" });
  try {
    const previous = await getMetaConnection(env.DB);
    let pages, adAccounts;
    if (env.META_SYSTEM_TOKEN) {
      [pages, adAccounts] = await Promise.all([
        graphList(metaVersion(env), "me/accounts", { fields: "id,name,access_token,instagram_business_account{id,name,username}", limit: 100, access_token: env.META_SYSTEM_TOKEN }, 500),
        graphList(metaVersion(env), "me/adaccounts", { fields: "id,name,account_id,currency", limit: 100, access_token: env.META_SYSTEM_TOKEN }, 500),
      ]);
    } else if (String(env.FEATURE_FB_LOGIN || "").toLowerCase() === "true" && previous?.userToken) {
      pages = previous.pages || [];
      adAccounts = previous.adAccounts || [];
    } else return json(503, { error: "META_SYSTEM_TOKEN is not configured" });
    const page = pages.find((item) => String(item.id) === pageId && (item.access_token || item.token));
    if (!page) return json(400, { error: "That Page is no longer available to the Meta System User. Refresh assets and try again." });
    const instagram = page.instagram_business_account || page.instagramAccounts?.find((item) => String(item.id) === instagramId);
    if (!instagram?.id || String(instagram.id) !== instagramId) return json(400, { error: "Choose the Instagram account linked to the selected Page" });
    const adAccount = adAccounts.find((item) => String(item.id) === adAccountId);
    if (!adAccount) return json(400, { error: "That ad account is no longer available to the Meta System User" });
    const pageToken = page.access_token || await decryptMetaToken(page.token, env, `meta:page:${pageId}`);
    const record = {
      schemaVersion: 2,
      ...(previous?.userToken ? { userToken: previous.userToken, pages: previous.pages || [], adAccounts: previous.adAccounts || [] } : {}),
      connectedAt: previous?.connectedAt || Date.now(),
      selected: {
        pageId, instagramId, instagramName: metaText(instagram.name || instagram.username || "", 160),
        adAccountId, adAccountName: metaText(adAccount.name || adAccount.account_id || adAccount.id, 200), adAccountNumber: metaText(adAccount.account_id || adAccount.id.replace(/^act_/, ""), 80), adAccountCurrency: metaText(adAccount.currency, 3),
      },
      page: {
        id: pageId, name: metaText(page.name || pageId, 160),
        token: await encryptMetaToken(pageToken, env, `meta:page:${pageId}`),
      },
      lastLeadSyncAt: previous?.lastLeadSyncAt || 0,
      lastAnalyticsSyncAt: previous?.lastAnalyticsSyncAt || 0,
      lastAdsSyncAt: previous?.lastAdsSyncAt || 0,
    };
    await persistMetaConnection(env.DB, record);
    await logMetaActivity(env.DB, auth.user, "meta_assets_selected", pageId);
    return json(200, { connection: publicMetaConnection(record) });
  } catch (error) { return json(502, { error: safeMetaError(error) }); }
}
