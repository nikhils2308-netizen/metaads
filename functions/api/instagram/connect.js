import { scoped } from "../../../lib/workspace.js";
import { requireAdmin, signInstagramState } from "../../../lib/instagram-connect.js";
import { configError, json, metaVersion } from "./_shared.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  const missing = configError(env).filter((name) => !name.startsWith("TOKEN_ENC_KEY") && !name.startsWith("META_API_VERSION"));
  if (missing.length) return json(503, { error: `Instagram connection needs ${missing.join(", ")}` });
  const version = metaVersion(env);
  const redirectUri = `${new URL(request.url).origin}/api/instagram/callback`;
  const state = await signInstagramState(env, auth.user.email);
  const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
  url.searchParams.set("client_id", env.META_APP_ID);
  url.searchParams.set("config_id", env.INSTAGRAM_CONFIG_ID);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  return json(200, { url: url.toString() });
}
