import { getSession, isEmailAllowed, json } from "../../../lib/verify.js";

export async function onRequestGet({ request, env }) {
  const user = await getSession(request, env);
  if (!user) return json(401, { user: null, error: "Sign in to continue" });
  return json(200, { user, isAdmin: isEmailAllowed(user.email, env.ADMIN_EMAILS) });
}
