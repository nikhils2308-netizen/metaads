import { getSession, isEmailAllowed } from "./verify.js";
import { getSettings, saveSettings } from "./leads.js";

export const META_PERMISSIONS = [
  "pages_show_list", "pages_read_engagement", "pages_manage_metadata", "pages_messaging",
  "pages_manage_ads", "leads_retrieval", "instagram_basic",
  "instagram_manage_messages", "ads_read", "ads_management", "business_management",
];

export const FEATURE_FB_LOGIN = (env) => String(env.FEATURE_FB_LOGIN || "").toLowerCase() === "true";

const encoder = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const unb64 = (value) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), (c) => c.charCodeAt(0));
const clean = (value, limit = 200) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);

export function isAdmin(user, env) {
  return !!user && isEmailAllowed(user.email, env.ADMIN_EMAILS);
}

export async function requireAdmin(request, env) {
  const user = await getSession(request, env);
  if (!user) return { response: new Response(JSON.stringify({ error: "Sign in to continue" }), { status: 401, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }) };
  if (!isAdmin(user, env)) return { response: new Response(JSON.stringify({ error: "Admin access is required" }), { status: 403, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }) };
  return { user };
}

function encryptionKey(env) {
  const value = String(env.TOKEN_ENC_KEY || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error("TOKEN_ENC_KEY must be 64 hexadecimal characters");
  const bytes = Uint8Array.from(value.match(/../g), (part) => Number.parseInt(part, 16));
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptMetaToken(token, env, context) {
  if (!token) throw new Error("A token is required");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(env);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, encoder.encode(String(token)));
  return { iv: b64(iv), ciphertext: b64(ciphertext) };
}

export async function decryptMetaToken(record, env, context) {
  if (!record?.iv || !record?.ciphertext) return "";
  const key = await encryptionKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(record.iv), additionalData: encoder.encode(context) }, key, unb64(record.ciphertext));
  return new TextDecoder().decode(plaintext);
}

export async function getMetaConnection(db) {
  return db ? await getSettings(db, "meta_connection") : null;
}

export function publicMetaConnection(record) {
  if (!record) return { connected: false };
  const legacyPage = Array.isArray(record.pages) ? record.pages.find((item) => item.id === record.selected?.pageId) : null;
  const page = record.selected?.pageId ? (record.page?.id === record.selected.pageId ? record.page : legacyPage) : null;
  const pageId = page?.id;
  const pageName = page?.name;
  const selection = record.selected || {};
  if (!pageId || !page?.token) {
    if (!selection.instagramId) return { connected: false };
    return {
      connected: true, systemUser: false, connectedAt: record.connectedAt || null,
      lastLeadSyncAt: record.lastLeadSyncAt || null, lastAnalyticsSyncAt: record.lastAnalyticsSyncAt || null,
      lastAdsSyncAt: record.lastAdsSyncAt || null,
      selected: { pageId: "", pageName: "", instagramId: selection.instagramId, instagramName: selection.instagramName || "", adAccountId: "", adAccountName: "", adAccountNumber: "", adAccountCurrency: "" },
    };
  }
  return {
    connected: true,
    systemUser: record.schemaVersion >= 2,
    connectedAt: record.connectedAt || null,
    lastLeadSyncAt: record.lastLeadSyncAt || null,
    lastAnalyticsSyncAt: record.lastAnalyticsSyncAt || null,
    lastAdsSyncAt: record.lastAdsSyncAt || null,
    selected: {
      pageId: selection.pageId || pageId || "", pageName: pageName || "",
      instagramId: selection.instagramId || "", instagramName: selection.instagramName || legacyPage?.instagramAccounts?.find((item) => item.id === selection.instagramId)?.name || "",
      adAccountId: selection.adAccountId || "", adAccountName: selection.adAccountName || record.adAccounts?.find((item) => item.id === selection.adAccountId)?.name || "",
      adAccountNumber: selection.adAccountNumber || record.adAccounts?.find((item) => item.id === selection.adAccountId)?.accountId || "",
      adAccountCurrency: selection.adAccountCurrency || record.adAccounts?.find((item) => item.id === selection.adAccountId)?.currency || "",
    },
  };
}

export async function getSelectedMeta(db, env) {
  const record = await getMetaConnection(db);
  if (!record?.selected?.pageId) {
    if (!record?.selected?.instagramId) return null;
    const { getConnectedInstagram } = await import("./instagram-connect.js");
    const direct = await getConnectedInstagram(db, env);
    if (!direct || direct.igUserId !== record.selected.instagramId) return null;
    return { record, selected: record.selected, instagramToken: direct.token, instagram: { id: direct.igUserId, username: direct.username } };
  }
  const page = record.page?.id === record.selected.pageId ? record.page : (record.pages || []).find((item) => item.id === record.selected.pageId);
  if (!page?.token) return null;
  const pageToken = await decryptMetaToken(page.token, env, `meta:page:${page.id}`);
  return { record, page, selected: record.selected, pageToken };
}

export async function persistMetaConnection(db, record) {
  await saveSettings(db, "meta_connection", record);
}

export async function logMetaActivity(db, user, action, assetId = "") {
  if (!db) return;
  const safeAction = clean(action, 80);
  const safeAsset = clean(assetId, 160);
  await db.prepare(`INSERT INTO activity_log (id, actor_email, action, asset_id, created_at)
    VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), clean(user?.email, 254).toLowerCase(), safeAction, safeAsset, Date.now()).run();
}

export const metaText = clean;
