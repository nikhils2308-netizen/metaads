import { spaceForEmail } from "../../../lib/workspace.js";
import { isEmailAllowed } from "../../../lib/verify.js";
import { instagramText as clean, logInstagramActivity, upsertInstagramAccount, verifyInstagramState } from "../../../lib/instagram-connect.js";
import { findAdAccounts } from "../../../lib/meta-ad-accounts.js";
import { igGet, metaVersion, safeMetaError, subscribeInstagramWebhooks } from "./_shared.js";

function redirect(origin, params) {
  const url = new URL(`${origin}/`);
  for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
  url.hash = "meta";
  return new Response(null, { status: 302, headers: { location: url.toString(), "cache-control": "no-store" } });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const origin = url.origin;
  if (url.searchParams.get("error")) {
    return redirect(origin, { ig: "error", message: clean(url.searchParams.get("error_description") || url.searchParams.get("error"), 160) });
  }
  const code = String(url.searchParams.get("code") || "");
  const state = await verifyInstagramState(env, url.searchParams.get("state") || "");
  if (!state) return redirect(origin, { ig: "error", message: "Instagram sign-in link expired or was invalid. Try again." });
  env = await spaceForEmail(env, state.email);
  if (!isEmailAllowed(state.email, env.ADMIN_EMAILS) || !isEmailAllowed(state.email, env.ALLOWED_EMAILS)) {
    return redirect(origin, { ig: "error", message: "Admin access is required to connect Instagram." });
  }
  if (!code) return redirect(origin, { ig: "error", message: "Instagram did not return an authorization code." });
  if (!env.DB) return redirect(origin, { ig: "error", message: "The D1 database is not configured." });
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) return redirect(origin, { ig: "error", message: "META_API_VERSION is not configured." });
  const redirectUri = `${origin}/api/instagram/callback`;
  try {
    const tokenData = await igGet(version, "oauth/access_token", {
      client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: redirectUri, code,
    });
    const token = String(tokenData?.access_token || "");
    if (!token) return redirect(origin, { ig: "error", message: "Meta did not return a valid access token." });

    const appToken = `${env.META_APP_ID}|${env.META_APP_SECRET}`;
    const debug = await igGet(version, "debug_token", { input_token: token, access_token: appToken });
    const scopes = Array.isArray(debug?.data?.scopes) ? debug.data.scopes.join(",") : "";
    const expiresAtRaw = Number(debug?.data?.expires_at || 0);
    const expiresAt = expiresAtRaw > 0 ? expiresAtRaw * 1000 : null; // 0 means the token never expires

    // A single login can share several Instagram accounts; store every one.
    const accounts = await igGet(version, "me/assigned_instagram_accounts", { fields: "id,username", access_token: token });
    const list = (Array.isArray(accounts?.data) ? accounts.data : []).filter((item) => item?.id).slice(0, 25);
    if (!list.length) return redirect(origin, { ig: "error", message: "No Instagram account is assigned to this Business Integration." });

    const names = [];
    for (const account of list) {
      const resolvedId = clean(account.id, 160);
      const username = clean(account.username || "", 160);
      await upsertInstagramAccount(env.DB, {
        email: state.email, igUserId: resolvedId, username, accountType: "", scopes, token, expiresAt, env,
      });
      names.push(username || resolvedId);
      await logInstagramActivity(env.DB, { email: state.email }, "instagram_connected", resolvedId);
      try {
        await subscribeInstagramWebhooks(env, resolvedId, token);
        await logInstagramActivity(env.DB, { email: state.email }, "instagram_webhooks_subscribed", resolvedId);
      } catch (error) {
        await logInstagramActivity(env.DB, { email: state.email }, "instagram_webhooks_subscribe_failed", `${resolvedId}: ${safeMetaError(error)}`.slice(0, 160));
      }
    }
    // Ad accounts are optional, so a problem here must not undo the connection.
    try { await findAdAccounts(env); } catch { /* The Ads page can look again. */ }
    return redirect(origin, { ig: "connected", accounts: names.join(",").slice(0, 300) });
  } catch (error) {
    return redirect(origin, { ig: "error", message: safeMetaError(error) });
  }
}
