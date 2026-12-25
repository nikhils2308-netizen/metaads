import { scoped } from "../../lib/workspace.js";
import { requireAdmin } from "../../lib/meta-connect.js";
import { json } from "../../lib/verify.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const requested = Number(new URL(request.url).searchParams.get("limit")) || 50;
  const limit = Math.min(100, Math.max(1, requested));
  try {
    const result = await env.DB.prepare(`SELECT actor_email, action, asset_id, created_at
      FROM activity_log ORDER BY created_at DESC, id DESC LIMIT ?`).bind(limit).all();
    return json(200, { items: (result.results || []).map((row) => ({
      actor: String(row.actor_email || ""), action: String(row.action || ""), assetId: String(row.asset_id || ""), at: Number(row.created_at) || 0,
    })) });
  } catch { return json(500, { error: "Could not load the admin activity log" }); }
}
