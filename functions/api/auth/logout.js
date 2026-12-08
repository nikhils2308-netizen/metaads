import { clearSessionCookie, json, isSameOrigin } from "../../../lib/verify.js";

export async function onRequestPost({ request }) {
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  return json(200, { ok: true }, { "set-cookie": clearSessionCookie(request) });
}
