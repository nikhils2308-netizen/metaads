import { scoped } from "../../../lib/workspace.js";
import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getLead, saveLead } from "../../../lib/leads.js";

// Social and form lead ids contain ":", which the browser sends as %3A and Pages passes through undecoded.
function leadId(params) {
  const raw = String(params.id || "");
  try { return decodeURIComponent(raw).slice(0, 160); } catch { return raw.slice(0, 160); }
}

export async function onRequestGet({ request, env, params }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    const lead = await getLead(env.DB, leadId(params));
    return lead ? json(200, { lead }) : json(404, { error: "Lead not found" });
  } catch { return json(500, { error: "Could not load the lead" }); }
}

export async function onRequestPut({ request, env, params }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const id = leadId(params);
  if (!id) return json(400, { error: "Lead ID is required" });
  try {
    await saveLead(env.DB, id, { ...body, id });
    return json(200, { ok: true, id });
  } catch { return json(500, { error: "Could not save the lead" }); }
}

export async function onRequestPatch({ request, env, params }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }
  const id = leadId(params);
  try {
    const current = await getLead(env.DB, id);
    if (!current) return json(404, { error: "Lead not found" });
    const merged = { ...current, ...body, id };
    if (Array.isArray(body.messages)) {
      const messages = new Map();
      for (const message of [...(current.messages || []), ...body.messages]) {
        const key = message.clientKey || message.platformMessageId || [message.dir, message.at, message.t].join("|");
        messages.set(key, message);
      }
      merged.messages = [...messages.values()].slice(-80);
    }
    if (Array.isArray(body.fuLog)) {
      const logs = new Map();
      for (const event of [...(current.fuLog || []), ...body.fuLog]) logs.set(`${event.key}|${event.at}`, event);
      merged.fuLog = [...logs.values()].slice(-100);
    }
    await saveLead(env.DB, id, merged);
    return json(200, { ok: true, id });
  } catch { return json(500, { error: "Could not update the lead" }); }
}

export async function onRequestDelete({ request, env, params }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    const result = await env.DB.prepare("DELETE FROM leads WHERE id = ?").bind(leadId(params)).run();
    return result.meta?.changes ? json(200, { ok: true }) : json(404, { error: "Lead not found" });
  } catch { return json(500, { error: "Could not delete the lead" }); }
}
