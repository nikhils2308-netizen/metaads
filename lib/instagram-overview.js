// Totals, change against the previous period and a daily series for one Instagram account.
import { getConnectedInstagram } from "./instagram-connect.js";
import { getSettings, saveSettings } from "./leads.js";
import { ensureInbox } from "./instagram-sync.js";
import { igGet, isPermissionError, metaVersion } from "../functions/api/instagram/_shared.js";

const DAY = 86400000;
const CACHE_MS = 10 * 60 * 1000;
const IST = 5.5 * 3600000;
export const METRICS = ["views", "reach", "total_interactions", "accounts_engaged", "profile_views", "likes", "comments", "shares", "saves", "website_clicks"];
const DAILY = ["views", "reach", "total_interactions"];
const num = (value) => (value != null && Number.isFinite(Number(value)) ? Number(value) : null);
const read = (row) => num(row?.total_value?.value ?? row?.values?.at?.(-1)?.value);
const pick = (data, names) => Object.fromEntries(names.map((name) => [name, read((data?.data || []).find((row) => row.name === name))]));

async function totals(ask, names, since, until, retry) {
  try { return pick(await ask(names, since, until), names); }
  catch (error) {
    if (isPermissionError(error) || !retry) throw error;
    const values = await Promise.all(names.map((name) => ask([name], since, until).then((data) => pick(data, [name])).catch(() => ({ [name]: null }))));
    return Object.assign({}, ...values);
  }
}

export async function getInstagramOverview(env, { account = "", days = 7, force = false } = {}) {
  const connected = await getConnectedInstagram(env.DB, env, account || undefined);
  if (!connected) throw new Error("Connect Instagram first");
  const version = metaVersion(env), id = connected.igUserId, now = Date.now();
  const cacheKey = `ig_overview:${id}:${days}`;
  const cached = await getSettings(env.DB, cacheKey);
  let result = cached && !force && now - (cached.fetchedAt || 0) < CACHE_MS ? cached : null;
  if (!result) {
    const ask = (names, since, until) => igGet(version, `${encodeURIComponent(id)}/insights`, {
      metric: names.join(","), metric_type: "total_value", period: "day", since: Math.floor(since / 1000), until: Math.floor(until / 1000), access_token: connected.token,
    });
    const today = Math.floor((now + IST) / DAY) * DAY - IST; // midnight in India
    const start = today - (days - 1) * DAY;
    const profile = await igGet(version, encodeURIComponent(id), { fields: "username,name,followers_count,follows_count,media_count,profile_picture_url", access_token: connected.token }).catch(() => ({}));
    result = {
      igUserId: id, username: connected.username || profile.username || "", name: String(profile.name || "").slice(0, 160), picture: String(profile.profile_picture_url || ""),
      followers: num(profile.followers_count), posts: num(profile.media_count), days, available: true, note: "", totals: {}, previous: {}, series: [], fetchedAt: now,
    };
    try {
      result.totals = await totals(ask, METRICS, start, now, true);
      const names = METRICS.filter((name) => result.totals[name] != null);
      if (names.length) result.previous = await totals(ask, names, start - days * DAY, start, false).catch(() => ({}));
      const stored = (await getSettings(env.DB, `ig_days:${id}`)) || {};
      const dates = Array.from({ length: days }, (_, i) => start + i * DAY);
      const fetchDay = async (at) => {
        const key = new Date(at + IST).toISOString().slice(0, 10);
        // Meta can revise the last two days; older days are final and are never asked for again.
        if (stored[key] && at < today - 2 * DAY) return { date: key, ...stored[key] };
        const values = await totals(ask, DAILY, at, Math.min(at + DAY, now), false).catch(() => null);
        if (values && at < today - 2 * DAY) stored[key] = values;
        return { date: key, ...(values || Object.fromEntries(DAILY.map((name) => [name, null]))) };
      };
      for (let i = 0; i < dates.length; i += 6) result.series.push(...await Promise.all(dates.slice(i, i + 6).map(fetchDay)));
      const keep = Object.fromEntries(Object.entries(stored).filter(([key]) => /^\d{4}-/.test(key)).sort().slice(-100));
      await saveSettings(env.DB, `ig_days:${id}`, keep).catch(() => {});
    } catch (error) {
      result.available = false;
      result.note = isPermissionError(error) ? "Instagram did not share insights for this account. Connect it again and allow insights." : String(error?.message || "Instagram insights are not available right now").slice(0, 200);
    }
    if (result.available) await saveSettings(env.DB, cacheKey, result).catch(() => {});
  }
  await ensureInbox(env.DB);
  const inbox = await env.DB.prepare(`SELECT
      COALESCE(SUM(kind = 'comment' AND created_at >= ?1), 0) AS comments, COALESCE(SUM(kind = 'dm' AND created_at >= ?1), 0) AS dms,
      COALESCE(SUM(replied_at IS NULL AND kind = 'dm' AND created_at >= ?1), 0) AS waiting
    FROM ig_inbox WHERE ig_user_id = ?2`).bind(now - days * DAY, id).first();
  return { ...result, inbox: inbox || { comments: 0, dms: 0, waiting: 0 } };
}
