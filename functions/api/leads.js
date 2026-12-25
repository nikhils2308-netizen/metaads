import { scoped } from "../../lib/workspace.js";
import { getSession, isSameOrigin, json } from "../../lib/verify.js";
import { leadFromRow, saveLead } from "../../lib/leads.js";

const encodeCursor = (row) => btoa(`${row.updated_at}|${row.id}`).replace(/=+$/g, "");
function decodeCursor(value) {
  try {
    const [updatedAt, ...parts] = atob(value).split("|");
    const id = parts.join("|");
    if (!id || !Number.isFinite(+updatedAt)) return null;
    return { updatedAt: +updatedAt, id };
  } catch { return null; }
}

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const url = new URL(request.url);
  const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get("limit") || "50", 10) || 50));
  const clauses = [];
  const values = [];
  const stage = url.searchParams.get("stage") || "";
  const source = url.searchParams.get("source") || "";
  if (stage) { clauses.push("stage = ?"); values.push(stage.slice(0, 40)); }
  if (source) { clauses.push("source = ?"); values.push(source.slice(0, 100)); }
  const query = (url.searchParams.get("q") || "").trim().slice(0, 100).replace(/[^\p{L}\p{N}@.+\-\s]/gu, "");
  if (query) {
    clauses.push("(name LIKE ? OR phone LIKE ? OR email LIKE ? OR course LIKE ? OR exam LIKE ? OR city LIKE ?)");
    for (let i = 0; i < 6; i++) values.push(`${query}%`);
  }
  const cursor = decodeCursor(url.searchParams.get("cursor") || "");
  if (cursor) { clauses.push("(updated_at < ? OR (updated_at = ? AND id < ?))"); values.push(cursor.updatedAt, cursor.updatedAt, cursor.id); }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  try {
    const result = await env.DB.prepare(`SELECT * FROM leads ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .bind(...values, limit + 1).all();
    const rows = result.results || [];
    const hasMore = rows.length > limit;
    if (hasMore) rows.pop();
    return json(200, { items: rows.map((row) => leadFromRow(row)), nextCursor: hasMore && rows.length ? encodeCursor(rows[rows.length - 1]) : null });
  } catch {
    return json(500, { error: "Could not load leads" });
  }
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const id = String(body?.id || crypto.randomUUID()).slice(0, 160);
  try {
    await saveLead(env.DB, id, { ...(body?.lead || body), id });
    return json(201, { id });
  } catch {
    return json(500, { error: "Could not save the lead" });
  }
}
