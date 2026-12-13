// Best-time-to-post heatmap: 7x24 average reach by IST weekday/hour from our
// own post history, optionally weighted by Meta's online_followers curve
// (also converted to IST) when the account has enough followers for it.
const IST_OFFSET_MIN = 330; // UTC+5:30
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const hour12 = (h) => {
  const period = h < 12 ? "AM" : "PM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh} ${period}`;
};

function toIst(ms) {
  const ist = new Date(ms + IST_OFFSET_MIN * 60000);
  return { day: ist.getUTCDay(), hour: ist.getUTCHours() };
}

export function buildPostHeatmap(posts) {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ sum: 0, count: 0 })));
  for (const post of posts) {
    const reach = Number(post.insights?.reach ?? post.reach);
    if (!post.timestamp || !Number.isFinite(reach)) continue;
    const ms = Date.parse(post.timestamp);
    if (!Number.isFinite(ms)) continue;
    const { day, hour } = toIst(ms);
    grid[day][hour].sum += reach;
    grid[day][hour].count += 1;
  }
  return grid.map((row) => row.map((cell) => (cell.count ? cell.sum / cell.count : 0)));
}

// `valueObj` is the online_followers metric's {"0":n, "1":n, ... "23":n} map,
// keyed by UTC hour. Returns a 24-length IST-indexed curve normalized to 0..1,
// or null if Meta returned no usable data (e.g. under 100 followers).
export function normalizedFollowerCurve(valueObj) {
  if (!valueObj || typeof valueObj !== "object") return null;
  const curve = new Array(24).fill(0);
  let any = false;
  for (const [hourStr, count] of Object.entries(valueObj)) {
    const utcHour = Number(hourStr);
    if (!Number.isFinite(utcHour) || utcHour < 0 || utcHour > 23) continue;
    const istHour = Math.round(utcHour + 5.5) % 24;
    const value = Number(count) || 0;
    curve[istHour] += value;
    if (value > 0) any = true;
  }
  if (!any) return null;
  const max = Math.max(...curve);
  return max > 0 ? curve.map((v) => v / max) : null;
}

export function combineHeatmap(reachHeatmap, followerCurve) {
  if (!followerCurve) return reachHeatmap;
  return reachHeatmap.map((row) => row.map((value, hour) => value * (0.5 + 0.5 * followerCurve[hour])));
}

export function topSlots(heatmap, limit = 3) {
  const cells = [];
  for (let day = 0; day < 7; day++) {
    for (let hour = 0; hour < 24; hour++) {
      if (heatmap[day][hour] > 0) cells.push({ day, hour, score: heatmap[day][hour] });
    }
  }
  cells.sort((a, b) => b.score - a.score);
  const picked = [];
  const usedDays = new Set();
  for (const cell of cells) {
    if (picked.length >= limit) break;
    if (usedDays.has(cell.day)) continue;
    picked.push(cell);
    usedDays.add(cell.day);
  }
  for (const cell of cells) {
    if (picked.length >= limit) break;
    if (picked.includes(cell)) continue;
    picked.push(cell);
  }
  return picked.map(({ day, hour }) => {
    const end = (hour + 2) % 24;
    const startLabel = hour12(hour), endLabel = hour12(end);
    const samePeriod = startLabel.slice(-2) === endLabel.slice(-2);
    const start = samePeriod ? startLabel.split(" ")[0] : startLabel;
    return `${DAY_NAMES[day]} ${start}–${endLabel}`;
  });
}
