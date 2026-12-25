// Comments and DMs of one Instagram account, searchable, with a count for every tracked word.
import { scoped } from "../../../lib/workspace.js";
import { isSameOrigin } from "../../../lib/verify.js";
import { requireAdmin } from "../../../lib/instagram-connect.js";
import { saveSettings } from "../../../lib/leads.js";
import { cleanKeywords, ensureInbox, getKeywords, leadFromInbox } from "../../../lib/instagram-sync.js";
import { json, requestedAccount } from "./_shared.js";

const PAGE = 50;
const like = (word) => `%${word.replace(/[\\%_]/g, "\\$&")}%`;

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const params = new URL(request.url).searchParams, account = requestedAccount(request);
  const kind = params.get("kind") === "dm" ? "dm" : "comment";
  if (!account) return json(400, { error: "Choose an Instagram account" });
  const search = (params.get("q") || "").trim().slice(0, 80), word = (params.get("word") || "").trim().slice(0, 40);
  const before = Number(params.get("before")) || 0;
  try {
    await ensureInbox(env.DB);
    const keywords = await getKeywords(env.DB);
    const where = ["i.ig_user_id = ?", "i.kind = ?"], values = [account, kind];
    if (word) { where.push("i.text LIKE ? ESCAPE '\\'"); values.push(like(word)); }
    if (search) { where.push("(i.text LIKE ? ESCAPE '\\' OR i.username LIKE ? ESCAPE '\\')"); values.push(like(search), like(search)); }
    if (params.get("waiting") === "1") where.push("i.replied_at IS NULL");
    if (before) { where.push("i.created_at < ?"); values.push(before); }
    const counts = keywords.map((_, i) => `COALESCE(SUM(text LIKE ?${i + 3} ESCAPE '\\'), 0) AS k${i}`).join(", ");
    const [rows, count] = await Promise.all([
      env.DB.prepare(`SELECT i.id, i.kind, i.media_id, i.from_id, i.username, i.text, i.created_at, i.replied_at, i.lead_id,
          (SELECT id FROM leads WHERE leads.id = i.lead_id) AS live_lead,
          (SELECT permalink FROM meta_analytics_daily m WHERE m.network = 'instagram_login' AND m.entity_type = 'media' AND m.entity_id = i.media_id ORDER BY snapshot_date DESC LIMIT 1) AS permalink,
          (SELECT name FROM meta_analytics_daily m WHERE m.network = 'instagram_login' AND m.entity_type = 'media' AND m.entity_id = i.media_id ORDER BY snapshot_date DESC LIMIT 1) AS caption
        FROM ig_inbox i WHERE ${where.join(" AND ")} ORDER BY i.created_at DESC LIMIT ${PAGE + 1}`).bind(...values).all(),
      env.DB.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(replied_at IS NULL), 0) AS waiting${counts ? `, ${counts}` : ""} FROM ig_inbox WHERE ig_user_id = ?1 AND kind = ?2`)
        .bind(account, kind, ...keywords.map(like)).first(),
    ]);
    const list = rows.results || [], more = list.length > PAGE;
    return json(200, {
      total: count?.total || 0, waiting: count?.waiting || 0, keywords: keywords.map((name, i) => ({ word: name, count: count?.[`k${i}`] || 0 })),
      items: list.slice(0, PAGE).map((row) => ({
        id: row.id, kind: row.kind, username: row.username, text: row.text, at: row.created_at, repliedAt: row.replied_at, leadId: row.live_lead || null,
        canLead: !!row.from_id, permalink: row.permalink || "", caption: (row.caption || "").slice(0, 120),
      })),
      nextBefore: more ? list[PAGE - 1].created_at : null,
    });
  } catch { return json(500, { error: "Could not load the Instagram messages" }); }
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const auth = await requireAdmin(request, env);
  if (auth.response) return auth.response;
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  try {
    if (Array.isArray(body?.keywords)) {
      const words = cleanKeywords(body.keywords);
      await saveSettings(env.DB, "instagram_keywords", { words });
      return json(200, { ok: true, keywords: words });
    }
    await ensureInbox(env.DB);
    const item = await env.DB.prepare("SELECT * FROM ig_inbox WHERE id = ? LIMIT 1").bind(String(body?.leadFor || "").slice(0, 300)).first();
    if (!item) return json(404, { error: "That message was not found" });
    if (!item.from_id || !item.ig_user_id) return json(409, { error: "Instagram did not share who wrote this" });
    // A lead that was deleted earlier leaves its id behind; clear it so the person can become a lead again.
    await env.DB.prepare("UPDATE ig_inbox SET lead_id = NULL WHERE ig_user_id = ? AND from_id = ? AND lead_id NOT IN (SELECT id FROM leads)").bind(item.ig_user_id, item.from_id).run();
    const rows = await env.DB.prepare("SELECT id, kind, from_id, username, text, created_at FROM ig_inbox WHERE ig_user_id = ? AND from_id = ? ORDER BY id = ? DESC, created_at DESC LIMIT 50")
      .bind(item.ig_user_id, item.from_id, item.id).all();
    const { leadId } = await leadFromInbox(env.DB, item.ig_user_id, rows.results);
    return json(200, { ok: true, leadId });
  } catch { return json(500, { error: "Could not save that" }); }
}
