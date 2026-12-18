import { json } from "../../../lib/verify.js";

export { json };

export function configError(env) {
  const missing = [];
  if (!env.META_SYSTEM_TOKEN) missing.push("META_SYSTEM_TOKEN");
  if (!env.META_APP_SECRET) missing.push("META_APP_SECRET");
  if (!env.META_VERIFY_TOKEN) missing.push("META_VERIFY_TOKEN");
  if (!/^[0-9a-f]{64}$/i.test(String(env.TOKEN_ENC_KEY || "").trim())) missing.push("TOKEN_ENC_KEY (64 hexadecimal characters)");
  if (!/^v\d+\.\d+$/.test(String(env.META_API_VERSION || "").trim())) missing.push("META_API_VERSION (set a currently supported Graph API version)");
  return missing;
}

export async function pauseForRateLimit(response) {
  let usage = [];
  for (const header of ["x-business-use-case-usage", "x-app-usage"]) {
    try {
      const value = JSON.parse(response.headers.get(header) || "null");
      const flatten = (item) => {
        if (Array.isArray(item)) item.forEach(flatten);
        else if (item && typeof item === "object") {
          if (Number.isFinite(Number(item.call_count))) usage.push(Number(item.call_count));
          if (Number.isFinite(Number(item.total_cputime))) usage.push(Number(item.total_cputime));
          if (Number.isFinite(Number(item.total_time))) usage.push(Number(item.total_time));
          Object.values(item).forEach((child) => { if (child && typeof child === "object") flatten(child); });
        }
      };
      flatten(value);
    } catch { /* Usage headers are optional and sometimes omitted. */ }
  }
  const max = usage.length ? Math.max(...usage) : 0;
  if (max >= 90) await new Promise((resolve) => setTimeout(resolve, 5000));
  else if (max >= 75) await new Promise((resolve) => setTimeout(resolve, 1500));
}

export async function graphRequest(version, path, params = {}, method = "GET") {
  const url = new URL(`https://graph.facebook.com/${version}/${path.replace(/^\/+/, "")}`);
  for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
  const response = await fetch(url, { method, headers: { accept: "application/json" } });
  await pauseForRateLimit(response);
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const error = new Error(String(data?.error?.message || "Meta Graph API request failed").slice(0, 300));
    error.code = data?.error?.code || response.status;
    error.type = data?.error?.type || "";
    throw error;
  }
  return data;
}

export const graphGet = graphRequest;

export async function graphList(version, path, params = {}, maxItems = 1000) {
  const first = new URL(`https://graph.facebook.com/${version}/${path.replace(/^\/+/, "")}`);
  for (const [key, value] of Object.entries(params)) if (value != null) first.searchParams.set(key, String(value));
  const all = [];
  let next = first;
  while (next && all.length < maxItems) {
    if (next.protocol !== "https:" || next.hostname !== "graph.facebook.com") throw new Error("Unexpected Meta pagination URL");
    const response = await fetch(next, { headers: { accept: "application/json" } });
    await pauseForRateLimit(response);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) {
      const error = new Error(String(data?.error?.message || "Meta Graph API request failed").slice(0, 300));
      error.code = data?.error?.code || response.status;
      error.type = data?.error?.type || "";
      throw error;
    }
    if (Array.isArray(data.data)) all.push(...data.data.slice(0, maxItems - all.length));
    next = data.paging?.next ? new URL(data.paging.next) : null;
  }
  if (next) throw new Error("Meta returned too many assets; narrow the connected business");
  return all;
}

export const metaVersion = (env) => String(env.META_API_VERSION || "").trim();
export const safeMetaError = (error) => {
  const message = String(error?.message || "Meta could not complete the request").replace(/access_token=([^&\s]+)/ig, "access_token=[hidden]");
  return message.slice(0, 260);
};
