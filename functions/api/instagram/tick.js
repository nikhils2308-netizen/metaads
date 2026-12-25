// Keeps comments and DMs arriving while nobody has the app open. Called by the
// scheduled GitHub workflow. It takes no input, returns no data and does nothing
// if the accounts were read in the last few minutes, so it needs no secret.
import { json } from "../../../lib/verify.js";
import { runStalestAccount } from "../../../lib/instagram-sync.js";

export async function onRequestPost({ env }) {
  if (!env.DB) return json(503, { ok: false });
  try { return json(200, { ok: true, ...(await runStalestAccount(env, 4 * 60 * 1000)) }); }
  catch { return json(502, { ok: false }); }
}
