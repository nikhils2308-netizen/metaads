import { clean, hasRecentContact, insertExternalLead, json, safeEqual } from "./_shared.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const secret = String(env.WEBSITE_WEBHOOK_SECRET || "");
  if (secret.length < 24) return json(503, { error: "Website form intake is not configured" });
  const authorization = request.headers.get("authorization") || "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : request.headers.get("x-webhook-secret") || "";
  if (!safeEqual(supplied, secret)) return json(401, { error: "Invalid form secret" });
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) return json(415, { error: "Send a JSON form submission" });
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 20000) return json(413, { error: "Form submission is too large" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid form submission" }); }
  if (clean(body?.website || body?.companyWebsite, 300)) return json(200, { ok: true });
  const name = clean(body?.name || body?.full_name, 160);
  const phone = clean(body?.phone || body?.phone_number, 80);
  const email = clean(body?.email, 254).toLowerCase();
  if (!name || (!phone && !email)) return json(400, { error: "Name and a phone number or email are required" });
  try {
    if (await hasRecentContact(env.DB, { email, phone })) return json(200, { ok: true, duplicate: true });
    const submittedId = clean(body?.submission_id || body?.id, 120);
    const externalId = submittedId || crypto.randomUUID();
    const id = await insertExternalLead(env.DB, "website", externalId, {
      name, phone, email, course: clean(body?.course, 200), exam: clean(body?.exam, 100),
      classStage: clean(body?.classStage || body?.class_stage, 100), city: clean(body?.city, 160),
      source: "Website", stage: "new", score: 0, lang: clean(body?.lang, 8) || "en",
      notes: clean(body?.message || body?.notes, 4000), createdAt: Number(body?.submitted_at) || Date.now(),
      metadata: { form: clean(body?.form_name, 160) },
    });
    return json(201, { ok: true, id });
  } catch {
    return json(500, { error: "Could not save the form submission" });
  }
}
