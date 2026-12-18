import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getConnectedInstagram, logInstagramActivity } from "../../../lib/instagram-connect.js";
import { getSelectedMeta } from "../../../lib/meta-connect.js";
import { metaVersion, safeMetaError } from "./_shared.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const clean = (value, limit = 2000) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, limit);

export async function onRequestPost({ request, env }) {
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const leadId = clean(body?.leadId, 160);
  const text = clean(body?.text, 2000);
  if (!leadId || !text) return json(400, { error: "Choose a lead and enter a message" });
  try {
    const lead = await env.DB.prepare("SELECT id, platform, platform_page_id, last_inbound_at, first_reply_sec FROM leads WHERE id = ? LIMIT 1").bind(leadId).first();
    if (!lead) return json(404, { error: "Lead not found" });
    if (!["instagram_login", "instagram"].includes(lead.platform)) return json(400, { error: "This lead does not have a connected Instagram conversation" });
    const item = await env.DB.prepare("SELECT * FROM ig_inbox WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1").bind(leadId).first();
    if (!item) return json(404, { error: "No Instagram comment or message found for this lead yet" });
    const connected = lead.platform === "instagram_login" ? await getConnectedInstagram(env.DB, env) : null;
    const meta = lead.platform === "instagram" ? await getSelectedMeta(env.DB, env) : null;
    if (lead.platform === "instagram_login" && !connected) return json(503, { error: "Connect Instagram before sending replies" });
    if (lead.platform === "instagram" && !meta?.selected?.instagramId) return json(503, { error: "Connect Instagram in Meta setup before sending replies" });
    if (lead.platform === "instagram_login" && lead.platform_page_id !== connected.igUserId) return json(403, { error: "This conversation is not for the connected Instagram account" });
    if (lead.platform === "instagram" && lead.platform_page_id !== meta.selected.instagramId) return json(403, { error: "This conversation is not for the selected Instagram account" });
    const instagramAccountId = connected?.igUserId || meta?.selected?.instagramId;
    const accessToken = connected?.token || meta?.pageToken || meta?.instagramToken;
    if (!instagramAccountId) return json(403, { error: "This conversation is not for the connected Instagram account" });
    const version = metaVersion(env);
    if (!/^v\d+\.\d+$/.test(version)) return json(503, { error: "META_API_VERSION is not configured" });

    if (item.kind === "dm") {
      if (!item.created_at || Date.now() - item.created_at >= DAY_MS)
        return json(409, { error: "Outside Instagram's 24-hour window — reply in the Instagram app" });
      const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(instagramAccountId)}/messages`);
      url.searchParams.set("access_token", accessToken);
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient: { id: item.from_id }, message: { text } }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.error || !result.message_id) return json(502, { error: result.error?.message ? safeMetaError({ message: result.error.message }) : "Instagram could not send the reply" });
    } else {
      const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(item.id)}/replies`);
      url.searchParams.set("access_token", accessToken);
      url.searchParams.set("message", text);
      const response = await fetch(url, { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.error) return json(502, { error: result.error?.message ? safeMetaError({ message: result.error.message }) : "Instagram could not post the reply" });
    }

    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE ig_inbox SET replied_at = ? WHERE id = ?").bind(now, item.id),
      env.DB.prepare("UPDATE leads SET last_out = ?, updated_at = ?, first_reply_sec = COALESCE(first_reply_sec, ?) WHERE id = ?")
        .bind(now, now, item.kind === "dm" && lead.first_reply_sec == null && lead.last_inbound_at ? Math.max(0, Math.round((now - lead.last_inbound_at) / 1000)) : null, leadId),
    ]);
    await logInstagramActivity(env.DB, user, "instagram_inbox_reply", `${item.kind}:${item.id}`);
    return json(200, { ok: true, repliedAt: now, kind: item.kind });
  } catch (error) {
    return json(500, { error: "Could not send the Instagram reply" });
  }
}
