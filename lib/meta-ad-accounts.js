// Ad accounts shared through the Instagram login. Each connection's token can
// see the ad accounts ticked on Meta's screen; the list is kept in settings and
// only the IDs are stored here, never a token.
import { getConnectedInstagram, instagramText as clean, listConnectedInstagram } from "./instagram-connect.js";
import { getSelectedMeta } from "./meta-connect.js";
import { getSettings, saveSettings } from "./leads.js";
import { graphGet, graphList, metaVersion } from "../functions/api/meta/_shared.js";

const KEY = "ads_connection";
const FIELDS = "id,name,account_id,currency,account_status,min_daily_budget,timezone_name";
// Meta counts these currencies in whole units; the rest are in hundredths.
const WHOLE = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
export const minorUnits = (currency) => WHOLE.has(String(currency).toUpperCase()) ? 1 : 100;

export async function getAdsConnection(db) {
  const saved = await getSettings(db, KEY);
  return { accounts: Array.isArray(saved?.accounts) ? saved.accounts : [], selectedId: String(saved?.selectedId || ""), checkedAt: saved?.checkedAt || 0, lastSyncAt: saved?.lastSyncAt || 0 };
}
export const saveAdsConnection = (db, value) => saveSettings(db, KEY, value);

export async function findAdAccounts(env) {
  const version = metaVersion(env), found = new Map(), failed = [];
  for (const { igUserId, username, token } of (await listConnectedInstagram(env.DB, env)).slice(0, 15)) {
    let list = [];
    try { list = await graphList(version, "me/adaccounts", { fields: FIELDS, limit: 50, access_token: token }, 50); }
    catch {
      try { list = await graphList(version, "me/assigned_ad_accounts", { fields: FIELDS, limit: 50, access_token: token }, 50); }
      catch (error) { if (![10, 200, 100, 294].includes(Number(error?.code))) failed.push(`@${username}`); }
    }
    for (const item of list) {
      const number = String(item.account_id || item.id || "").replace(/\D/g, "").slice(0, 32);
      if (!number) continue;
      const row = found.get(number) || {
        id: `act_${number}`, number, name: clean(item.name, 120) || number, currency: clean(item.currency, 8), status: Number(item.account_status) || 0,
        minDaily: (Number(item.min_daily_budget) || 0) / minorUnits(item.currency), timezone: clean(item.timezone_name, 60), igUserIds: [],
      };
      if (!row.igUserIds.includes(igUserId)) row.igUserIds.push(igUserId);
      found.set(number, row);
    }
  }
  const before = await getAdsConnection(env.DB);
  // A connection that could not be read just now keeps what it had.
  if (failed.length) for (const old of before.accounts) if (!found.has(old.number)) found.set(old.number, old);
  const accounts = [...found.values()];
  const selectedId = accounts.some((item) => item.id === before.selectedId) ? before.selectedId : accounts[0]?.id || "";
  const value = { ...before, accounts, selectedId, checkedAt: Date.now(), lastSyncAt: selectedId === before.selectedId ? before.lastSyncAt : 0 };
  await saveAdsConnection(env.DB, value);
  if (selectedId !== before.selectedId) await clearInsights(env.DB);
  return { ...value, failed };
}

export const clearInsights = (db) => db.prepare("DELETE FROM meta_ads_insights").run();

// The token and account the Ads pages work with: the ad account chosen in the
// app, or the older system-user setup when that is what is configured.
export async function getAdsSource(env, igUserId) {
  const saved = await getAdsConnection(env.DB);
  const account = saved.accounts.find((item) => item.id === saved.selectedId);
  if (account) {
    const ids = igUserId ? account.igUserIds.filter((id) => id === igUserId) : account.igUserIds;
    for (const id of ids) {
      const connected = await getConnectedInstagram(env.DB, env, id);
      if (connected?.token) return { kind: "instagram", account, token: connected.token, igUserId: id };
    }
    if (igUserId) return { kind: "instagram", account, token: "", igUserId };
  }
  if (env.META_SYSTEM_TOKEN) {
    const selected = await getSelectedMeta(env.DB, env);
    if (selected?.selected.adAccountId) return {
      kind: "system", token: env.META_SYSTEM_TOKEN, igUserId: "",
      account: { id: selected.selected.adAccountId, number: String(selected.selected.adAccountNumber || "").replace(/\D/g, ""), name: selected.selected.adAccountName || "", currency: selected.selected.adAccountCurrency || "" },
    };
  }
  return null;
}

export async function listCampaigns(env) {
  const source = await getAdsSource(env);
  if (!source?.token) return [];
  const page = await graphGet(metaVersion(env), `${source.account.id}/campaigns`, { fields: "id,name,effective_status,created_time", limit: 25, access_token: source.token });
  return (Array.isArray(page?.data) ? page.data : []).map((item) => ({
    id: clean(item.id, 40), name: clean(item.name, 200), status: clean(item.effective_status, 40), createdAt: Date.parse(item.created_time) || 0,
    link: `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${source.account.number}&selected_campaign_ids=${encodeURIComponent(item.id)}`,
  }));
}
