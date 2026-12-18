import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getConnectedInstagram } from "../../../lib/instagram-connect.js";
import { getSelectedMeta } from "../../../lib/meta-connect.js";
import { clean } from "../webhooks/_shared.js";
import { metaVersion } from "./_shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function onRequestPost({ request, env }) {
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const leadId = clean(body?.leadId, 160);
  const text = clean(body?.text, 2000);
  if (!leadId || !text) return json(400, { error: "Choose a lead and enter a message" });
  try {
    const lead = await env.DB.prepare(`SELECT id, platform, platform_user_id, platform_page_id, last_inbound_at, first_reply_sec
      FROM leads WHERE id = ? LIMIT 1`).bind(leadId).first();
    if (!lead) return json(404, { error: "Lead not found" });
    if (!["instagram_login", "instagram"].includes(lead.platform) || !lead.platform_user_id)
      return json(400, { error: "This lead does not have a connected Instagram conversation" });
    if (!lead.last_inbound_at || Date.now() - lead.last_inbound_at >= DAY_MS)
      return json(409, { error: "The 24-hour reply window has closed. Use the WhatsApp click-to-chat link or contact the student through another consented channel." });
    const version = metaVersion(env);
    if (!/^v\d+\.\d+$/.test(version)) return json(503, { error: "META_API_VERSION is not configured" });
    let instagramAccountId, accessToken;
    if (lead.platform === "instagram_login") {
      const connected = await getConnectedInstagram(env.DB, env);
      if (!connected) return json(503, { error: "Connect Instagram before sending replies" });
      if (lead.platform_page_id !== connected.igUserId) return json(403, { error: "This conversation is not for the connected Instagram account" });
      instagramAccountId = connected.igUserId;
      accessToken = connected.token;
    } else {
      const connection = await getSelectedMeta(env.DB, env);
      if (!connection?.selected?.instagramId) return json(503, { error: "Connect Instagram in Meta setup before sending replies" });
      if (lead.platform_page_id !== connection.selected.instagramId) return json(403, { error: "This conversation is not for the selected Instagram account" });
      instagramAccountId = connection.selected.instagramId;
      accessToken = connection.pageToken||connection.instagramToken;
    }
    const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(instagramAccountId)}/messages`);
    url.searchParams.set("access_token", accessToken);
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipient: { id: lead.platform_user_id }, message: { text } }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error || !result.message_id) return json(502, { error: "Instagram could not send the reply" });
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO messages
        (id, lead_id, client_key, platform_message_id, dir, text, by, at, platform, status, metadata_json)
        VALUES (?, ?, ?, ?, 'out', ?, 'Counsellor', ?, ?, 'sent', '{}')`)
        .bind(crypto.randomUUID(), leadId, `${lead.platform}:${result.message_id}`, clean(result.message_id, 240), text, now, lead.platform),
      env.DB.prepare("UPDATE leads SET last_out = ?, updated_at = ?, first_reply_sec = COALESCE(first_reply_sec, ?) WHERE id = ?")
        .bind(now, now, lead.first_reply_sec == null && lead.last_inbound_at ? Math.max(0, Math.round((now - lead.last_inbound_at) / 1000)) : null, leadId),
    ]);
    return json(200, { ok: true, message: { id: result.message_id, dir: "out", t: text, by: "Counsellor", at: now, platform: lead.platform, status: "sent" } });
  } catch {
    return json(500, { error: "Could not send the Instagram reply" });
  }
}
