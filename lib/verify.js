// Shared helper for the API functions (outside /functions so it is not a route).
// Checks a Google access token with Google, and the optional ALLOWED_EMAILS list.
export async function verifyGoogle(request, env) {
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) return { ok: false, status: 401, error: "Please sign in" };
  const r = await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(token));
  if (!r.ok) return { ok: false, status: 401, error: "Session expired, sign in again" };
  const info = await r.json();
  if (env.GOOGLE_CLIENT_ID && info.aud !== env.GOOGLE_CLIENT_ID && info.azp !== env.GOOGLE_CLIENT_ID) {
    return { ok: false, status: 401, error: "Token was not issued for this app" };
  }
  const email = String(info.email || "").toLowerCase();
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
