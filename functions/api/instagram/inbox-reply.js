import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getConnectedInstagram, logInstagramActivity } from "../../../lib/instagram-connect.js";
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
    const lead = await env.DB.prepare("SELECT id, platform, platform_page_id FROM leads WHERE id = ? LIMIT 1").bind(leadId).first();
    if (!lead) return json(404, { error: "Lead not found" });
    if (lead.platform !== "instagram_login") return json(400, { error: "This lead does not have a connected Instagram conversation" });
    const item = await env.DB.prepare("SELECT * FROM ig_inbox WHERE lead_id = ? ORDER BY created_at DESC LIMIT 1").bind(leadId).first();
    if (!item) return json(404, { error: "No Instagram comment or message found for this lead yet" });
    // Reply from the account the student wrote to, never from another one.
    const connected = await getConnectedInstagram(env.DB, env, lead.platform_page_id || undefined);
    if (!connected) return json(503, { error: "Connect Instagram before sending replies" });
    if (lead.platform_page_id && lead.platform_page_id !== connected.igUserId)
      return json(403, { error: "The Instagram account for this conversation is no longer connected" });
    const version = metaVersion(env);
    if (!/^v\d+\.\d+$/.test(version)) return json(503, { error: "META_API_VERSION is not configured" });

    if (item.kind === "dm") {
      if (!item.created_at || Date.now() - item.created_at >= DAY_MS)
        return json(409, { error: "Outside Instagram's 24-hour window — reply in the Instagram app" });
      const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(connected.igUserId)}/messages`);
      url.searchParams.set("access_token", connected.token);
      const response = await fetch(url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient: { id: item.from_id }, message: { text } }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.error || !result.message_id) return json(502, { error: result.error?.message ? safeMetaError({ message: result.error.message }) : "Instagram could not send the reply" });
    } else {
      const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(item.id)}/replies`);
      url.searchParams.set("access_token", connected.token);
      url.searchParams.set("message", text);
      const response = await fetch(url, { method: "POST" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.error) return json(502, { error: result.error?.message ? safeMetaError({ message: result.error.message }) : "Instagram could not post the reply" });
    }

    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE ig_inbox SET replied_at = ? WHERE id = ?").bind(now, item.id),
      env.DB.prepare("UPDATE leads SET last_out = ?, updated_at = ? WHERE id = ?").bind(now, now, leadId),
    ]);
    await logInstagramActivity(env.DB, user, "instagram_inbox_reply", `${item.kind}:${item.id}`);
    return json(200, { ok: true, repliedAt: now, kind: item.kind });
  } catch (error) {
    return json(500, { error: "Could not send the Instagram reply" });
  }
}
