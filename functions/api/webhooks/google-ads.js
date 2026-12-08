import { clean, insertExternalLead, json, safeEqual } from "./_shared.js";

function columnData(row) {
  const result = {};
  for (const item of Array.isArray(row?.user_column_data) ? row.user_column_data : []) {
    const key = String(item?.column_id || "").toUpperCase();
    const value = clean(item?.string_value, 500);
    if (["FULL_NAME", "FIRST_NAME", "LAST_NAME", "PHONE_NUMBER", "EMAIL"].includes(key)) result[key] = value;
  }
  return result;
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const key = String(env.GOOGLE_ADS_WEBHOOK_KEY || "");
  if (key.length < 24) return json(503, { error: "Google Ads intake is not configured" });
  let body;
  try { body = await request.json(); } catch { return json(400, { error: "Invalid Google Ads payload" }); }
  if (!safeEqual(body?.google_key || body?.Google_key || "", key)) return json(401, { error: "Invalid Google Ads webhook key" });
  const leadId = clean(body?.lead_id || body?.leadId, 240);
  if (!leadId) return json(400, { error: "Google Ads lead_id is required" });
  const columns = columnData(body);
  const name = columns.FULL_NAME || [columns.FIRST_NAME, columns.LAST_NAME].filter(Boolean).join(" ");
  const phone = columns.PHONE_NUMBER || "";
  const email = columns.EMAIL || "";
  if (!name && !phone && !email) return json(400, { error: "No name, phone number, or email was provided" });
  const submittedAt = body?.lead_submit_time;
  const parsedSubmittedAt = typeof submittedAt === "number"
    ? (submittedAt > 100000000000 ? submittedAt : submittedAt * 1000)
    : Date.parse(String(submittedAt || ""));
  try {
    const id = await insertExternalLead(env.DB, "google_ads", leadId, {
      name: name || email || phone, phone, email, source: "Google ad", stage: "new", score: 0,
      createdAt: Number.isFinite(parsedSubmittedAt) && parsedSubmittedAt > 0 ? parsedSubmittedAt : Date.now(),
      campaign: clean(body?.campaign_id, 160), metadata: { adgroupId: clean(body?.adgroup_id, 160), formId: clean(body?.form_id, 160) },
    });
    return json(200, { ok: true, id });
  } catch {
    return json(500, { error: "Could not save the Google Ads lead" });
  }
}
