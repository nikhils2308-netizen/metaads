// Separate spaces for separate people. The main space uses the DB binding and
// ALLOWED_EMAILS. Each guest space has a database of its own (DB2, DB3, ...)
// and a secret with the emails that belong to it (DB2_EMAILS, ...). A request
// is handed an env that holds only its own database, so no query can reach
// another space.
import { getSession, isEmailAllowed } from "./verify.js";
import { SCHEMA } from "./schema.js";

const SLOTS = ["DB2", "DB3", "DB4", "DB5", "DB6", "DB7", "DB8", "DB9"];
// Secrets that belong to the main company and must never work in a guest space.
const MAIN_ONLY = ["META_SYSTEM_TOKEN", "WEBSITE_WEBHOOK_SECRET", "GOOGLE_ADS_WEBHOOK_KEY", "FEATURE_FB_LOGIN"];
const prepared = new Set();

function guestView(env, slot) {
  const view = { ...env, DB: env[slot], ALLOWED_EMAILS: env[`${slot}_EMAILS`], ADMIN_EMAILS: env[`${slot}_EMAILS`], SPACE: slot.slice(2) };
  for (const key of [...MAIN_ONLY, ...SLOTS, ...SLOTS.map((name) => `${name}_EMAILS`)]) delete view[key];
  return view;
}

const guests = (env) => SLOTS.filter((slot) => env[slot] && String(env[`${slot}_EMAILS`] || "").trim());

async function open(env, slot) {
  if (!prepared.has(slot)) {
    await env[slot].batch(SCHEMA.map((sql) => env[slot].prepare(sql)));
    prepared.add(slot);
  }
  return guestView(env, slot);
}

// The space an email belongs to. The main list wins; unknown emails get the main env, which refuses them.
export async function spaceForEmail(env, email) {
  if (env.SPACE || isEmailAllowed(email, env.ALLOWED_EMAILS)) return env;
  const slot = guests(env).find((name) => isEmailAllowed(email, env[`${name}_EMAILS`]));
  return slot ? open(env, slot) : env;
}

export async function scoped(request, env) {
  if (env.SPACE || await getSession(request, env)) return env;
  for (const slot of guests(env)) if (await getSession(request, guestView(env, slot))) return open(env, slot);
  return env;
}

// For public pages that name their space in the link (?s=2). Returns null when there is no such space.
export async function spaceByNumber(env, number) {
  if (!number) return env;
  const slot = guests(env).find((name) => name === `DB${number}`);
  return slot ? open(env, slot) : null;
}

// Every space, for work that is not tied to a signed-in person (webhooks, background checks).
export async function allSpaces(env) {
  const list = [env];
  for (const slot of guests(env)) list.push(await open(env, slot));
  return list;
}
