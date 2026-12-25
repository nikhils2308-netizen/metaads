import { spaceForEmail } from "../../../lib/workspace.js";
import { createSessionCookie, isEmailAllowed, json, verifyGoogleIdToken } from "../../../lib/verify.js";

export async function onRequestPost({ request, env }) {
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const clientId = String(env.GOOGLE_CLIENT_ID || "").trim();
  if (!clientId) return json(503, { error: "Google sign-in is not configured" });
  if (!String(env.SESSION_SECRET || "").trim() || String(env.SESSION_SECRET).length < 32) {
    return json(503, { error: "Session signing is not configured" });
  }
  if (!String(env.ALLOWED_EMAILS || "").trim()) return json(503, { error: "No allowed sign-in emails are configured" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const user = await verifyGoogleIdToken(String(body?.credential || ""), clientId);
  if (!user) return json(401, { error: "Google sign-in could not be verified" });
  env = await spaceForEmail(env, user.email);
  if (!isEmailAllowed(user.email, env.ALLOWED_EMAILS)) return json(403, { error: "This Google account is not on the allowed email list" });
  const now = Date.now();
  try {
    await env.DB.prepare(`INSERT INTO users (id, email, name, created_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET id = excluded.id, name = excluded.name, last_seen_at = excluded.last_seen_at`)
      .bind(user.id, user.email, user.name, now, now).run();
    const cookie = await createSessionCookie(user, env, request);
    return json(200, { user, isAdmin: isEmailAllowed(user.email, env.ADMIN_EMAILS), space: env.SPACE || "" }, { "set-cookie": cookie });
  } catch (error) {
    return json(500, { error: "Could not create the app session" });
  }
}
