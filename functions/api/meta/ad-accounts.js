import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { logMetaActivity, requireAdmin } from "../../../lib/meta-connect.js";
import { clearInsights, findAdAccounts, getAdsConnection, getAdsSource, listCampaigns, saveAdsConnection } from "../../../lib/meta-ad-accounts.js";
import { json, safeMetaError } from "./_shared.js";

const view = (saved, extra = {}) => ({
  accounts: saved.accounts.map(({ id, number, name, currency, status, minDaily, igUserIds }) => ({ id, number, name, currency, status, minDaily, igUserIds })),
  selectedId: saved.selectedId, lastSyncAt: saved.lastSyncAt || null, ...extra,
});

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    let saved = await getAdsConnection(env.DB);
    if (new URL(request.url).searchParams.get("refresh") === "1" || !saved.checkedAt) saved = await findAdAccounts(env);
    const ready = !!(await getAdsSource(env))?.token;
    let campaigns = [], note = "";
    if (ready) try { campaigns = await listCampaigns(env); } catch (error) { note = safeMetaError(error); }
    return json(200, view(saved, { ready, campaigns, note }));
  } catch (error) { return json(502, { error: safeMetaError(error) }); }
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  const body = await request.json().catch(() => ({}));
  const saved = await getAdsConnection(env.DB);
  const account = saved.accounts.find((item) => item.id === body?.accountId);
  if (!account) return json(400, { error: "Choose an ad account from the list" });
  if (account.id !== saved.selectedId) {
    await saveAdsConnection(env.DB, { ...saved, selectedId: account.id, lastSyncAt: 0 });
    await clearInsights(env.DB);
    await logMetaActivity(env.DB, auth.user, "ad_account_selected", account.id);
  }
  return json(200, { ok: true, selectedId: account.id });
}
