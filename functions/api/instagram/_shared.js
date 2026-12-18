import { json } from "../../../lib/verify.js";
import { saveSettings } from "../../../lib/leads.js";
import { metaVersion, pauseForRateLimit, safeMetaError } from "../meta/_shared.js";

export { json, metaVersion, safeMetaError };

// Instagram API with Unified Login: Business Integration System User tokens
// call the standard Facebook Graph API host, not graph.instagram.com.
const HOST = "graph.facebook.com";

export function configError(env) {
  const missing = [];
  if (!env.META_APP_ID) missing.push("META_APP_ID");
  if (!env.INSTAGRAM_CONFIG_ID) missing.push("INSTAGRAM_CONFIG_ID");
  if (!env.META_APP_SECRET) missing.push("META_APP_SECRET");
  if (!env.META_VERIFY_TOKEN) missing.push("META_VERIFY_TOKEN");
  if (!/^[0-9a-f]{64}$/i.test(String(env.TOKEN_ENC_KEY || "").trim())) missing.push("TOKEN_ENC_KEY (64 hexadecimal characters)");
  if (!/^v\d+\.\d+$/.test(String(env.META_API_VERSION || "").trim())) missing.push("META_API_VERSION (set a currently supported Graph API version)");
  if (!String(env.SESSION_SECRET || "").trim() || String(env.SESSION_SECRET).length < 32) missing.push("SESSION_SECRET (32+ characters)");
  return missing;
}

export async function igRequest(version, path, params = {}, method = "GET") {
  const url = new URL(`https://${HOST}/${version}/${path.replace(/^\/+/, "")}`);
  for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
  const response = await fetch(url, { method, headers: { accept: "application/json" } });
  await pauseForRateLimit(response);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const error = new Error(String(data?.error?.message || data?.error_message || "Instagram Graph API request failed").slice(0, 300));
    error.code = data?.error?.code || response.status;
    throw error;
  }
  return data;
}

export const igGet = igRequest;

export async function igList(version, path, params = {}, maxItems = 1000) {
  const first = new URL(`https://${HOST}/${version}/${path.replace(/^\/+/, "")}`);
  for (const [key, value] of Object.entries(params)) if (value != null) first.searchParams.set(key, String(value));
  const all = [];
  let next = first;
  while (next && all.length < maxItems) {
    if (next.protocol !== "https:" || next.hostname !== HOST) throw new Error("Unexpected Instagram pagination URL");
    const response = await fetch(next, { headers: { accept: "application/json" } });
    await pauseForRateLimit(response);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(String(data?.error?.message || "Instagram Graph API request failed").slice(0, 300));
    if (Array.isArray(data.data)) all.push(...data.data.slice(0, maxItems - all.length));
    next = data.paging?.next ? new URL(data.paging.next) : null;
  }
  return all;
}

// The Instagram account a request is about: ?account=<ig user id>. Empty
// means "the default account" (the most recently updated connection).
export function requestedAccount(request) {
  try {
    const value = new URL(request.url).searchParams.get("account") || "";
    return /^[0-9]{1,40}$/.test(value) ? value : "";
  } catch { return ""; }
}

export const INSTAGRAM_WEBHOOK_FIELDS = "messages,comments";

export async function subscribeInstagramWebhooks(env, igUserId, token) {
  const result = await igRequest(metaVersion(env), `${encodeURIComponent(igUserId)}/subscribed_apps`,
    { subscribed_fields: INSTAGRAM_WEBHOOK_FIELDS, access_token: token }, "POST");
  if (result?.success === false) throw new Error("Meta did not confirm the Instagram webhook subscription");
  const record = { subscribedAt: Date.now(), subscribedFields: INSTAGRAM_WEBHOOK_FIELDS.split(",") };
  await saveSettings(env.DB, `instagram_webhook:${igUserId}`, record);
  return record;
}

// instagram_manage_insights is not granted by this app's Business Login
// configuration; insights calls must fail soft rather than error the request.
export function isPermissionError(error) {
  const code = Number(error?.code);
  if ([10, 200, 294, 299, 3918, 10800].includes(code)) return true;
  return /permission/i.test(String(error?.message || ""));
}
