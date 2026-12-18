import { isSameOrigin } from "../../../lib/verify.js";
import { decryptMetaToken, encryptMetaToken, getMetaConnection, logMetaActivity, metaText, persistMetaConnection, publicMetaConnection, requireAdmin } from "../../../lib/meta-connect.js";
import { graphList, json, metaVersion, safeMetaError } from "./_shared.js";
import { getConnectedInstagram } from "../../../lib/instagram-connect.js";

export async function onRequestPut({ request, env }) {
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
  if (!instagramId) return json(400, { error: "Choose an Instagram account" });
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
    } else if (!pageId) { pages = []; adAccounts = []; }
    else return json(503, { error: "META_SYSTEM_TOKEN is not configured" });
    const page = pageId ? pages.find((item) => String(item.id) === pageId && (item.access_token || item.token)) : null;
    const instagram = page?.instagram_business_account || page?.instagramAccounts?.find((item) => String(item.id) === instagramId);
    let directAccount = null;
    if (!pageId || !page || !instagram?.id || String(instagram.id) !== instagramId) {
      directAccount = await env.DB.prepare("SELECT ig_user_id, username, account_type FROM instagram_accounts WHERE ig_user_id = ? LIMIT 1").bind(instagramId).first();
      if (!directAccount) return json(400, { error: "Choose an Instagram account linked to the selected Page or an authorized direct Instagram account" });
      const direct = await getConnectedInstagram(env.DB, env);
      if (!direct || direct.igUserId !== instagramId) return json(403, { error: "Direct Instagram authorization is unavailable; reconnect it and try again" });
    }
    const adAccount = adAccounts.find((item) => String(item.id) === adAccountId);
    if (pageId && !page) return json(400, { error: "Choose a Page returned by the connected Meta business" });
    if (adAccountId && !adAccount) return json(400, { error: "That ad account is no longer available to the Meta System User" });
    if (page && (!adAccountId || !adAccount)) return json(400, { error: "Choose an ad account for the selected Page" });
    if (!page && adAccountId) return json(400, { error: "Choose a Page before saving an ad account" });
    const pageToken = page ? page.access_token || await decryptMetaToken(page.token, env, `meta:page:${pageId}`) : "";
    const record = {
      schemaVersion: 2,
      ...(previous?.userToken ? { userToken: previous.userToken, pages: previous.pages || [], adAccounts: previous.adAccounts || [] } : {}),
      connectedAt: previous?.connectedAt || Date.now(),
      selected: {
        pageId: page ? pageId : "", instagramId, instagramName: metaText(instagram?.name || instagram?.username || directAccount?.username || "", 160),
        adAccountId: adAccount?.id || "", adAccountName: metaText(adAccount?.name || adAccount?.account_id || adAccount?.id || "", 200), adAccountNumber: metaText(adAccount?.account_id || adAccount?.id?.replace(/^act_/, "") || "", 80), adAccountCurrency: metaText(adAccount?.currency || "", 3),
      },
      ...(page ? { page: {
        id: pageId, name: metaText(page.name || pageId, 160),
        token: await encryptMetaToken(pageToken, env, `meta:page:${pageId}`),
      } } : {}),
      lastLeadSyncAt: previous?.lastLeadSyncAt || 0,
      lastAnalyticsSyncAt: previous?.lastAnalyticsSyncAt || 0,
      lastAdsSyncAt: previous?.lastAdsSyncAt || 0,
    };
    if (!page && previous?.page?.token) record.page = previous.page;
    await persistMetaConnection(env.DB, record);
    await logMetaActivity(env.DB, auth.user, "meta_assets_selected", pageId);
    return json(200, { connection: publicMetaConnection(record) });
  } catch (error) { return json(502, { error: safeMetaError(error) }); }
}
