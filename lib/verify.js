// Shared helper for the API functions (outside /functions so it is not a route).
// Checks a Google access token with Google, and the optional ALLOWED_EMAILS list.
export async function verifyGoogle(request, env) {
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) return { ok: false, status: 401, error: "Please sign in" };
  const clientId = String(env.GOOGLE_CLIENT_ID || "").trim();
  if (!clientId) return { ok: false, status: 503, error: "Google sign-in is not configured" };
  let r;
  try {
    r = await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(token));
  } catch {
    return { ok: false, status: 502, error: "Could not verify the Google session" };
  }
  if (!r.ok) return { ok: false, status: 401, error: "Session expired, sign in again" };
  let info;
  try { info = await r.json(); } catch {
    return { ok: false, status: 502, error: "Google returned an invalid session response" };
  }
  if (info.aud !== clientId && info.azp !== clientId) {
    return { ok: false, status: 401, error: "Token was not issued for this app" };
  }
  const email = String(info.email || "").toLowerCase();
  if (!email) return { ok: false, status: 401, error: "Google did not provide an email for this account" };
  const list = String(env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (list.length) {
    const domain = email.split("@")[1] || "";
    const allowed = list.some((x) => x === email || (x.startsWith("@") && x.slice(1) === domain));
    if (!allowed) return { ok: false, status: 403, error: "This Google account is not allowed", email };
  }
  return { ok: true, email };
}

export const json = (status, obj) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
