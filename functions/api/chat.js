// Optional AI replies through Claude. Free hosting; the Claude API itself is billed per use.
// Without ANTHROPIC_API_KEY the app still works, using built-in rule-based replies.
import { scoped } from "../../lib/workspace.js";
import { getSession, json } from "../../lib/verify.js";

const MAX_PROMPT = 24000;
const MAX_TOKENS = 700;
const PER_MINUTE = 12;
const hits = new Map();

export function onRequestGet({ env }) {
  return json(200, { ready: Boolean(env.ANTHROPIC_API_KEY && env.GOOGLE_CLIENT_ID) });
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  if (!env.ANTHROPIC_API_KEY) return json(503, { error: "AI is not configured" });

  const user = await getSession(request, env); // only signed-in (and allowed) users can spend your AI credit
  if (!user) return json(401, { error: "Sign in to continue" });

  const now = Date.now();
  const list = (hits.get(user.email) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(user.email, list);
  if (list.length > PER_MINUTE) return json(429, { error: "Too many requests, wait a minute" });

  let body = {};
  try { body = await request.json(); } catch (e) {}
  const prompt = String(body.prompt || "").slice(0, MAX_PROMPT);
  if (!prompt) return json(400, { error: "Empty prompt" });

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL || "claude-haiku-5-5",
      max_tokens: MAX_TOKENS,
      messages: [{ role: "user", content: body.json ? prompt + "\n\nRespond with the JSON object only, no other text." : prompt }],
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return json(502, { error: data?.error?.message || "AI request failed" });
  const text = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  return json(200, { text });
}
