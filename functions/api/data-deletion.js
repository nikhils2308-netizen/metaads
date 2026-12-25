import { allSpaces } from "../../lib/workspace.js";
import { json } from "../../lib/verify.js";

const encoder = new TextEncoder();

function decodeBase64Url(value) {
  const padded = String(value || "").replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - String(value || "").length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function sameBytes(left, right) {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) diff |= left[index] ^ right[index];
  return diff === 0;
}

async function verifySignedRequest(value, secret) {
  const parts = String(value || "").split(".");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const payloadBytes = decodeBase64Url(parts[1]);
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes));
    if (payload.algorithm !== "HMAC-SHA256" || !/^\d{1,32}$/.test(String(payload.user_id || ""))) return null;
    const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(parts[1])));
    if (!sameBytes(expected, decodeBase64Url(parts[0]))) return null;
    return payload;
  } catch { return null; }
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const secret = String(env.META_APP_SECRET || "");
  if (secret.length < 16) return json(503, { error: "Meta data deletion callback is not configured" });
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.length > 16384) return json(413, { error: "Request is too large" });
  const bodyText = new TextDecoder().decode(raw);
  let signedRequest = "";
  try {
    const form = new URLSearchParams(bodyText);
    signedRequest = form.get("signed_request") || JSON.parse(bodyText).signed_request || "";
  } catch { signedRequest = new URLSearchParams(bodyText).get("signed_request") || ""; }
  const verifiedRequest = await verifySignedRequest(signedRequest, secret);
  if (!verifiedRequest) return json(401, { error: "Meta data deletion signature is invalid" });

  const now = Date.now();
  const metaUserId = String(verifiedRequest.user_id);
  const confirmationCode = crypto.randomUUID().replace(/-/g, "");
  const record = env.DB.prepare(`INSERT INTO meta_deletion_requests (confirmation_code,status,requested_at,completed_at) VALUES (?,'completed',?,?)`)
      .bind(confirmationCode, now, now);
  const erase = (db) => [
    db.prepare(`DELETE FROM messages WHERE lead_id IN (
      SELECT id FROM leads WHERE platform IN ('messenger','instagram') AND platform_user_id = ?
    )`).bind(metaUserId),
    db.prepare(`DELETE FROM followup_log WHERE lead_id IN (
      SELECT id FROM leads WHERE platform IN ('messenger','instagram') AND platform_user_id = ?
    )`).bind(metaUserId),
    db.prepare("DELETE FROM leads WHERE platform IN ('messenger','instagram') AND platform_user_id = ?").bind(metaUserId),
  ];
  try {
    for (const space of await allSpaces(env)) if (space !== env) await space.DB.batch(erase(space.DB));
    await env.DB.batch([record, ...erase(env.DB)]);
    const statusUrl = new URL("/data-deletion/", request.url);
    statusUrl.searchParams.set("code", confirmationCode);
    return json(200, { url: statusUrl.toString(), confirmation_code: confirmationCode });
  } catch { return json(500, { error: "Meta data deletion could not be completed" }); }
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const code = new URL(request.url).searchParams.get("code") || "";
  if (!/^[a-f0-9]{32}$/.test(code)) return json(400, { error: "A valid confirmation code is required" });
  try {
    const row = await env.DB.prepare("SELECT status,requested_at,completed_at FROM meta_deletion_requests WHERE confirmation_code = ? LIMIT 1").bind(code).first();
    if (!row) return json(404, { error: "Deletion request was not found" });
    return json(200, { status: row.status, requestedAt: Number(row.requested_at) || 0, completedAt: Number(row.completed_at) || 0 });
  } catch { return json(500, { error: "Could not check deletion status" }); }
}
