import { scoped } from "../../../lib/workspace.js";
import { getSession, json } from "../../../lib/verify.js";

const funnelStages = [
  ["new", ["new", "qualified", "booked", "counselled", "admitted", "paid"]],
  ["qualified", ["qualified", "booked", "counselled", "admitted", "paid"]],
  ["booked", ["booked", "counselled", "admitted", "paid"]],
  ["counselled", ["counselled", "admitted", "paid"]],
  ["admitted", ["admitted", "paid"]],
  ["paid", ["paid"]],
];

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  if (!await getSession(request, env)) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const days = Math.max(1, Math.min(3650, Number.parseInt(new URL(request.url).searchParams.get("days") || "30", 10) || 30));
  const since = Date.now() - days * 86400000;
  const expressions = funnelStages.map(([name, stages]) => {
    const values = stages.map((stage) => `'${stage}'`).join(",");
    return `SUM(CASE WHEN stage IN (${values}) OR (stage = 'lost' AND lost_from IN (${values})) THEN 1 ELSE 0 END) AS reached_${name}`;
  }).join(", ");
  try {
    const [summary, sources, waiting, median] = await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS total, ${expressions},
          SUM(CASE WHEN stage = 'lost' THEN 1 ELSE 0 END) AS lost,
          COALESCE(SUM(CAST(json_extract(fee_json, '$.paid') AS REAL)), 0) AS fees,
          COALESCE(SUM(CASE WHEN stage IN ('admitted','paid') THEN max(0,
            CAST(json_extract(fee_json, '$.total') AS REAL) - CAST(json_extract(fee_json, '$.paid') AS REAL)) ELSE 0 END), 0) AS pending
        FROM leads INDEXED BY leads_created_id WHERE created_at >= ?`).bind(since).first(),
      env.DB.prepare(`SELECT COALESCE(NULLIF(source, ''), 'Other') AS source, COUNT(*) AS count,
          SUM(CASE WHEN stage IN ('admitted','paid') THEN 1 ELSE 0 END) AS admitted,
          COALESCE(SUM(CAST(json_extract(fee_json, '$.paid') AS REAL)), 0) AS fees
        FROM leads INDEXED BY leads_created_id WHERE created_at >= ? GROUP BY source ORDER BY count DESC LIMIT 100`).bind(since).all(),
      env.DB.prepare(`SELECT COUNT(*) AS count FROM leads INDEXED BY leads_waiting_scan
        WHERE stage IN ('new','qualified') AND last_in > last_out AND last_in > 0 AND last_in < ?`).bind(Date.now() - 900000).first(),
      env.DB.prepare(`SELECT AVG(first_reply_sec) AS median FROM (
          SELECT first_reply_sec, ROW_NUMBER() OVER (ORDER BY first_reply_sec) AS row_number,
            COUNT(*) OVER () AS row_count
          FROM leads INDEXED BY leads_created_id WHERE created_at >= ? AND first_reply_sec IS NOT NULL
        ) WHERE row_number IN ((row_count + 1) / 2, (row_count + 2) / 2)`).bind(since).first(),
    ]);
    return json(200, { days, summary, sources: sources.results || [], waiting: waiting?.count || 0, medianReplySec: median?.median ?? null });
  } catch {
    return json(500, { error: "Could not load lead statistics" });
  }
}
