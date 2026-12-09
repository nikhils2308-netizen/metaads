import { isEmailAllowed } from "../../../lib/verify.js";
import { igGet, instagramText as clean, logInstagramActivity, upsertInstagramAccount, verifyInstagramState } from "../../../lib/instagram-connect.js";
import { igRequestUnversioned, metaVersion, safeMetaError } from "./_shared.js";

function redirect(origin, params) {
  const url = new URL(`${origin}/`);
  for (const [key, value] of Object.entries(params)) if (value != null) url.searchParams.set(key, String(value));
  url.hash = "instagram";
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
  if (!isEmailAllowed(state.email, env.ADMIN_EMAILS) || !isEmailAllowed(state.email, env.ALLOWED_EMAILS)) {
    return redirect(origin, { ig: "error", message: "Admin access is required to connect Instagram." });
  }
  if (!code) return redirect(origin, { ig: "error", message: "Instagram did not return an authorization code." });
  if (!env.DB) return redirect(origin, { ig: "error", message: "The D1 database is not configured." });
  const version = metaVersion(env);
  if (!/^v\d+\.\d+$/.test(version)) return redirect(origin, { ig: "error", message: "META_API_VERSION is not configured." });
  const redirectUri = `${origin}/api/instagram/callback`;
  try {
    const exchangeBody = new URLSearchParams({
      client_id: env.INSTAGRAM_APP_ID, client_secret: env.INSTAGRAM_APP_SECRET,
      grant_type: "authorization_code", redirect_uri: redirectUri, code,
    });
    const shortResponse = await fetch("https://api.instagram.com/oauth/access_token", { method: "POST", body: exchangeBody });
    const shortData = await shortResponse.json().catch(() => ({}));
    const shortToken = String(shortData?.access_token || "");
    const shortUserId = clean(shortData?.user_id, 160);
    if (!shortResponse.ok || !shortToken || !shortUserId) return redirect(origin, { ig: "error", message: "Instagram did not return a valid authorization token." });

    // Not version-prefixed: https://graph.instagram.com/access_token?grant_type=ig_exchange_token
    const longData = await igRequestUnversioned("access_token", {
      grant_type: "ig_exchange_token", client_secret: env.INSTAGRAM_APP_SECRET, access_token: shortToken,
    });
    const longToken = String(longData?.access_token || "");
    if (!longToken) return redirect(origin, { ig: "error", message: "Instagram did not return a long-lived token." });
    const expiresAt = Date.now() + (Number(longData.expires_in) || 60 * 86400) * 1000;

    const profile = await igGet(version, "me", { fields: "user_id,username,account_type,name", access_token: longToken });
    const resolvedId = clean(profile?.user_id || profile?.id || shortUserId, 160);

    await upsertInstagramAccount(env.DB, {
      email: state.email, igUserId: resolvedId, username: clean(profile?.username || "", 160),
      accountType: clean(profile?.account_type || "", 40), token: longToken, expiresAt, env,
    });
    await logInstagramActivity(env.DB, { email: state.email }, "instagram_connected", resolvedId);
    return redirect(origin, { ig: "connected" });
  } catch (error) {
    return redirect(origin, { ig: "error", message: safeMetaError(error) });
  }
}
