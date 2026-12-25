import { scoped } from "../../../lib/workspace.js";
import { getSession, json } from "../../../lib/verify.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const leadId = String(new URL(request.url).searchParams.get("leadId") || "").slice(0, 160);
  if (!leadId) return json(400, { error: "leadId is required" });
  try {
    const result = await env.DB.prepare(`SELECT id, kind, media_id, from_id, username, text, created_at, replied_at
      FROM ig_inbox WHERE lead_id = ? ORDER BY created_at ASC LIMIT 200`).bind(leadId).all();
    return json(200, { items: (result.results || []).map((row) => ({
      id: row.id, kind: row.kind, mediaId: row.media_id, fromId: row.from_id, username: row.username,
      text: row.text, at: row.created_at, repliedAt: row.replied_at || null,
    })) });
  } catch { return json(500, { error: "Could not load the Instagram conversation" }); }
}
