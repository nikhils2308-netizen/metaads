import { decryptInstagramToken, encryptInstagramToken } from "./instagram-connect.js";
import { igRequestUnversioned } from "../functions/api/instagram/_shared.js";

const TEN_DAYS_MS = 10 * 24 * 60 * 60 * 1000;

export async function refreshInstagramTokens(env) {
  if (!env.DB) return { checked: 0, refreshed: 0 };
  const rows = (await env.DB.prepare("SELECT * FROM instagram_accounts").all()).results || [];
  let refreshed = 0;
  for (const row of rows) {
    if (!row.token_expires_at || row.token_expires_at - Date.now() > TEN_DAYS_MS) continue;
    try {
      const token = await decryptInstagramToken(row.access_token_enc, env, row.ig_user_id);
      if (!token) continue;
      const data = await igRequestUnversioned("refresh_access_token", { grant_type: "ig_refresh_token", access_token: token });
      const newToken = String(data?.access_token || "");
      if (!newToken) continue;
      const expiresAt = Date.now() + (Number(data.expires_in) || 60 * 86400) * 1000;
      const tokenEnc = await encryptInstagramToken(newToken, env, row.ig_user_id);
      await env.DB.prepare("UPDATE instagram_accounts SET access_token_enc = ?, token_expires_at = ?, updated_at = ? WHERE ig_user_id = ?")
        .bind(tokenEnc, expiresAt, Date.now(), row.ig_user_id).run();
      refreshed++;
    } catch (error) {
      console.error("Instagram token refresh failed", String(error?.message || error).slice(0, 200));
    }
  }
  return { checked: rows.length, refreshed };
}
