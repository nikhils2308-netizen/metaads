const SESSION_COOKIE = "aar_session";
const SESSION_TTL = 7 * 24 * 60 * 60;
let cachedJwks = null;
let cachedJwksUntil = 0;

export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
});

const decode = (value) => {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
};
const encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const decodeJson = (part) => JSON.parse(new TextDecoder().decode(decode(part)));

export function isEmailAllowed(email, rawList) {
  const normalized = String(email || "").trim().toLowerCase();
  const allowed = String(rawList || "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (!normalized || !allowed.length) return false;
  const domain = normalized.split("@")[1] || "";
  return allowed.some((value) => value.startsWith("@") ? value.slice(1) === domain : value === normalized);
}

async function googleKeys() {
  if (cachedJwks && Date.now() < cachedJwksUntil) return cachedJwks;
  const response = await fetch("https://www.googleapis.com/oauth2/v3/certs", { cf: { cacheTtl: 300 } });
  if (!response.ok) throw new Error("Google signing keys are unavailable");
  const body = await response.json();
  if (!Array.isArray(body.keys)) throw new Error("Google signing keys are invalid");
  const maxAge = +(response.headers.get("cache-control") || "").match(/max-age=(\d+)/i)?.[1] || 3600;
  cachedJwks = body.keys;
  cachedJwksUntil = Date.now() + Math.min(maxAge, 86400) * 1000;
  return cachedJwks;
}

export async function verifyGoogleIdToken(token, clientId) {
  try {
    if (!token || !clientId) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJson(parts[0]);
    const claims = decodeJson(parts[1]);
    if (header.alg !== "RS256" || !header.kid) return null;
    if (!["accounts.google.com", "https://accounts.google.com"].includes(claims.iss)) return null;
    if (claims.aud !== clientId || (claims.azp && claims.azp !== clientId)) return null;
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(claims.exp) || claims.exp <= now || (claims.iat && claims.iat > now + 60)) return null;
    if (!claims.sub || !claims.email || claims.email_verified !== true) return null;
    let keys = await googleKeys();
    let jwk = keys.find((key) => key.kid === header.kid && key.use === "sig");
    if (!jwk) {
      cachedJwksUntil = 0;
      keys = await googleKeys();
      jwk = keys.find((key) => key.kid === header.kid && key.use === "sig");
    }
    if (!jwk) return null;
    const publicKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, decode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!valid) return null;
    return { id: String(claims.sub), email: String(claims.email).trim().toLowerCase(), name: String(claims.name || claims.email).slice(0, 160) };
  } catch {
    return null;
  }
}

async function sessionKey(env) {
  const secret = String(env.SESSION_SECRET || "");
  if (secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function createSessionCookie(user, env, request) {
  const claims = { sub: user.id, email: user.email, name: user.name, exp: Math.floor(Date.now() / 1000) + SESSION_TTL };
  const payload = encode(new TextEncoder().encode(JSON.stringify(claims)));
  const signature = encode(await crypto.subtle.sign("HMAC", await sessionKey(env), new TextEncoder().encode(payload)));
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${payload}.${signature}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}${secure}`;
}

export function clearSessionCookie(request) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export async function getSession(request, env) {
  const cookie = (request.headers.get("cookie") || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  if (!cookie) return null;
  try {
    const value = cookie.slice(SESSION_COOKIE.length + 1);
    const split = value.lastIndexOf(".");
    if (split < 1) return null;
    const payload = value.slice(0, split);
    const signature = decode(value.slice(split + 1));
    const valid = await crypto.subtle.verify("HMAC", await sessionKey(env), signature, new TextEncoder().encode(payload));
    if (!valid) return null;
    const claims = decodeJson(payload);
    if (!claims.sub || !claims.email || claims.exp <= Math.floor(Date.now() / 1000) || !isEmailAllowed(claims.email, env.ALLOWED_EMAILS)) return null;
    return { id: String(claims.sub), email: String(claims.email), name: String(claims.name || claims.email) };
  } catch {
    return null;
  }
}

export const isSameOrigin = (request) => {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
};
