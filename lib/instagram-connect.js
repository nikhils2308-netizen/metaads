import { decryptMetaToken, encryptMetaToken, isAdmin, logMetaActivity, metaText, requireAdmin } from "./meta-connect.js";
import { saveLead } from "./leads.js";

export { requireAdmin, isAdmin, logMetaActivity as logInstagramActivity, metaText as instagramText };

const encoder = new TextEncoder();
const clean = (value, limit = 300) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const unb64 = (value) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), (c) => c.charCodeAt(0));

async function stateKey(env) {
  const secret = String(env.SESSION_SECRET || "");
  if (secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signInstagramState(env, email) {
  const payload = b64(encoder.encode(JSON.stringify({ e: String(email || "").toLowerCase(), n: crypto.randomUUID(), t: Date.now() })));
  const signature = b64(await crypto.subtle.sign("HMAC", await stateKey(env), encoder.encode(payload)));
  return `${payload}.${signature}`;
}

export async function verifyInstagramState(env, state, maxAgeMs = 10 * 60 * 1000) {
  try {
    const value = String(state || "");
    const split = value.lastIndexOf(".");
    if (split < 1) return null;
    const payload = value.slice(0, split);
    const signature = unb64(value.slice(split + 1));
    const valid = await crypto.subtle.verify("HMAC", await stateKey(env), signature, encoder.encode(payload));
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(unb64(payload)));
    if (!claims?.e || !claims?.t || Date.now() - Number(claims.t) > maxAgeMs) return null;
    return { email: String(claims.e) };
  } catch {
    return null;
  }
}

export async function encryptInstagramToken(token, env, igUserId) {
  const record = await encryptMetaToken(token, env, `instagram:user:${igUserId}`);
  return JSON.stringify(record);
}

export async function decryptInstagramToken(encoded, env, igUserId) {
  if (!encoded) return "";
  let record;
  try { record = JSON.parse(encoded); } catch { return ""; }
  return decryptMetaToken(record, env, `instagram:user:${igUserId}`);
}

export async function upsertInstagramAccount(db, { email, igUserId, username, accountType, scopes, token, expiresAt, env }) {
  const now = Date.now();
  const tokenEnc = await encryptInstagramToken(token, env, igUserId);
  const existing = await db.prepare("SELECT id, connected_at FROM instagram_accounts WHERE ig_user_id = ? LIMIT 1").bind(igUserId).first();
  const id = existing?.id || crypto.randomUUID();
  const connectedAt = existing?.connected_at || now;
  await db.prepare(`INSERT INTO instagram_accounts
      (id, user_email, ig_user_id, username, account_type, access_token_enc, token_expires_at, connected_at, updated_at, scopes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(ig_user_id) DO UPDATE SET
      user_email=excluded.user_email, username=excluded.username, account_type=excluded.account_type,
      access_token_enc=excluded.access_token_enc, token_expires_at=excluded.token_expires_at, updated_at=excluded.updated_at,
      scopes=excluded.scopes`)
    .bind(id, clean(email, 254).toLowerCase(), clean(igUserId, 160), clean(username, 160), clean(accountType, 40), tokenEnc, expiresAt ?? null, connectedAt, now, clean(scopes, 500))
    .run();
  return id;
}

// One app can hold several connected Instagram accounts. With an igUserId the
// matching account is returned (or null); without one, the most recently
// updated account is the default, which keeps single-account behaviour.
export async function getInstagramAccount(db, igUserId) {
  if (!db) return null;
  const id = clean(igUserId, 160);
  if (id) return db.prepare("SELECT * FROM instagram_accounts WHERE ig_user_id = ? LIMIT 1").bind(id).first();
  return db.prepare("SELECT * FROM instagram_accounts ORDER BY updated_at DESC LIMIT 1").first();
}

export async function listInstagramAccounts(db) {
  if (!db) return [];
  const result = await db.prepare("SELECT * FROM instagram_accounts ORDER BY connected_at ASC, ig_user_id ASC").all();
  return result.results || [];
}

export async function listConnectedInstagram(db, env) {
  const rows = await listInstagramAccounts(db);
  const connected = [];
  for (const row of rows) {
    const token = await decryptInstagramToken(row.access_token_enc, env, row.ig_user_id).catch(() => "");
    if (token) connected.push({ row, igUserId: row.ig_user_id, username: row.username || "", token });
  }
  return connected;
}

export async function deleteInstagramAccount(db, igUserId) {
  if (!db) return;
  await db.prepare("DELETE FROM instagram_accounts WHERE ig_user_id = ?").bind(igUserId).run();
}

export function publicInstagramConnection(row) {
  if (!row?.ig_user_id) return { connected: false };
  return {
    connected: true,
    igUserId: row.ig_user_id,
    username: row.username || "",
    accountType: row.account_type || "",
    connectedBy: row.user_email || "",
    connectedAt: row.connected_at || null,
    tokenExpiresAt: row.token_expires_at || null,
    updatedAt: row.updated_at || null,
    scopes: row.scopes ? row.scopes.split(",").filter(Boolean) : [],
  };
}

export async function getConnectedInstagram(db, env, igUserId) {
  const row = await getInstagramAccount(db, igUserId);
  if (!row?.ig_user_id) return null;
  const token = await decryptInstagramToken(row.access_token_enc, env, row.ig_user_id);
  if (!token) return null;
  return { row, igUserId: row.ig_user_id, username: row.username || "", token };
}

// Shared by the webhook inbound path and the polling sync: one Instagram
// counterpart (platform_user_id) always maps to the same lead, keyed by the
// connected business account (platform_page_id). Only sets name/notes when
// the lead is first created, so later syncs never overwrite counsellor edits.
export async function upsertInstagramLead(db, businessId, userId, { source, createdAt, name, notes, exam, classStage, intent } = {}) {
  const row = await db.prepare(`SELECT id FROM leads WHERE platform = 'instagram_login' AND platform_user_id = ? AND platform_page_id = ? LIMIT 1`)
    .bind(userId, businessId).first();
  const leadId = row?.id || `instagram_login:${businessId}:${userId}`.slice(0, 160);
  if (!row) {
    await saveLead(db, leadId, {
      id: leadId, name: name || "Instagram enquiry", notes: notes || "", source, stage: "new", score: 0,
      exam: exam || "", classStage: classStage || "", intent: intent || {},
      platform: "instagram_login", platformUserId: userId, platformPageId: businessId, externalId: null,
      createdAt, lastIn: createdAt, lastInboundAt: createdAt,
    });
  }
  return { leadId, isNew: !row };
}
