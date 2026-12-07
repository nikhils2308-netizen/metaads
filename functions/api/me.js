// Tells the page whether this Google account may use the app (ALLOWED_EMAILS).
import { verifyGoogle, json } from "../../lib/verify.js";
export async function onRequestGet({ request, env }) {
  const v = await verifyGoogle(request, env);
  if (!v.ok) return json(v.status, { allowed: false, error: v.error, email: v.email || "" });
  return json(200, { allowed: true, email: v.email });
}
