import { scoped } from "../../../lib/workspace.js";
import { getSession, isSameOrigin, json } from "../../../lib/verify.js";
import { getSettings } from "../../../lib/leads.js";
import { LANGUAGES, TONES, buildAiPrompt, templateCopy } from "../../../lib/adstudio-copy.js";

const clean = (value, limit = 300) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, limit);
const MAX_TOKENS = 1400;
const PER_MINUTE = 8;
const hits = new Map();

function rowToCopy(row) {
  let copy = {};
  try { copy = JSON.parse(row.copy_json || "{}"); } catch { /* ignore malformed rows */ }
  return {
    id: row.id, createdBy: row.created_by, postId: row.post_id, postCaption: row.post_caption,
    exam: row.exam, instituteName: row.institute_name, city: row.city, offer: row.offer,
    tone: row.tone, language: row.language, includeRealResults: !!row.include_real_results,
    realResultsText: row.real_results_text, generator: row.generator, copy, createdAt: row.created_at,
  };
}

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  try {
    const result = await env.DB.prepare("SELECT * FROM ad_copies ORDER BY created_at DESC LIMIT 50").all();
    return json(200, { items: (result.results || []).map(rowToCopy) });
  } catch { return json(500, { error: "Could not load saved ad copy" }); }
}

async function aiCopy(env, input, languages) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const prompt = buildAiPrompt({ ...input, languages });
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL || "claude-haiku-5-5", max_tokens: MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => ({}));
  const text = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    const out = {};
    for (const lang of languages) {
      const set = parsed[lang];
      if (!set || !Array.isArray(set.headlines) || !Array.isArray(set.primaryTexts) || !Array.isArray(set.hashtags)) return null;
      out[lang] = {
        headlines: set.headlines.slice(0, 3).map((h) => String(h).slice(0, 40)),
        primaryTexts: set.primaryTexts.slice(0, 2).map((t) => String(t).slice(0, 600)),
        cta: ["Send message", "Learn more", "Book now"].includes(set.cta) ? set.cta : "Send message",
        hashtags: set.hashtags.slice(0, 10).map((h) => String(h).slice(0, 40)),
      };
    }
    return out;
  } catch { return null; }
}

export async function onRequestPost({ request, env }) {
  env = await scoped(request, env);
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!isSameOrigin(request)) return json(403, { error: "Cross-origin request blocked" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });

  const now = Date.now();
  const recent = (hits.get(user.email) || []).filter((t) => now - t < 60000);
  recent.push(now);
  hits.set(user.email, recent);
  if (recent.length > PER_MINUTE) return json(429, { error: "Too many requests, wait a minute" });

  let body = {};
  try { body = await request.json(); } catch { return json(400, { error: "Invalid request body" }); }

  const profile = (await getSettings(env.DB, "profile").catch(() => null)) || {};
  const input = {
    postId: clean(body.postId, 160),
    postCaption: clean(body.postCaption, 600),
    exam: clean(body.exam || "Other", 80),
    instituteName: clean(body.instituteName || profile.name || "", 160),
    city: clean(body.city || profile.city || "Chennai", 80),
    offer: clean(body.offer, 200),
    tone: TONES.includes(body.tone) ? body.tone : "Friendly",
    includeRealResults: !!body.includeRealResults,
    realResultsText: clean(body.realResultsText, 400),
  };
  const requestedLanguage = LANGUAGES.includes(body.language) || body.language === "all" ? body.language : "all";
  const languages = requestedLanguage === "all" ? LANGUAGES : [requestedLanguage];

  let copy = null, generator = "template";
  try {
    copy = await aiCopy(env, input, languages);
    if (copy) generator = "ai";
  } catch { copy = null; }
  if (!copy) {
    const full = templateCopy(input);
    copy = {};
    for (const lang of languages) copy[lang] = full[lang];
  }

  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(`INSERT INTO ad_copies
      (id, created_by, post_id, post_caption, exam, institute_name, city, offer, tone, language,
       include_real_results, real_results_text, generator, copy_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, user.email, input.postId, input.postCaption, input.exam, input.instituteName, input.city, input.offer,
        input.tone, requestedLanguage, input.includeRealResults ? 1 : 0, input.realResultsText, generator, JSON.stringify(copy), now)
      .run();
  } catch { return json(500, { error: "Could not save the generated ad copy" }); }

  return json(200, { id, generator, copy, createdAt: now });
}
