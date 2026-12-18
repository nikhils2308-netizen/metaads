// Boost advisor scoring: ranks cached Instagram posts for ad-boost potential.
// Score = 0.35*normalized(reach) + 0.25*engagementRate + 0.2*saveRate + 0.2*shareRate, plus a small recency bonus.
const numOr0 = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const pct = (value) => Math.round(value * 1000) / 10;

const OBJECTIVE_LABEL = { awareness: "Awareness", engagement: "Engagement", leads: "Messages / Leads" };

function scorePost(post, maxReach) {
  const insights = post.insights || {};
  const reachRaw = insights.reach, savedRaw = insights.saved, sharesRaw = insights.shares;
  const reach = numOr0(reachRaw), likes = numOr0(insights.likes), comments = numOr0(insights.comments);
  const saved = numOr0(savedRaw), shares = numOr0(sharesRaw);
  const insightsMissing = post.insightsAvailable === false || reachRaw == null || savedRaw == null || sharesRaw == null;
  const engagementRate = reach > 0 ? (likes + comments + saved + shares) / reach : 0;
  const saveRate = reach > 0 ? saved / reach : 0;
  const shareRate = reach > 0 ? shares / reach : 0;
  const normReach = maxReach > 0 ? reach / maxReach : 0;
  const ageDays = post.timestamp ? Math.max(0, (Date.now() - Date.parse(post.timestamp)) / 86400000) : 9999;
  const recencyBonus = ageDays < 30 ? (1 - ageDays / 30) * 5 : 0;
  const awarenessPart = 0.35 * normReach;
  const engagementPart = 0.25 * Math.min(engagementRate, 1);
  const savePart = 0.2 * Math.min(saveRate, 1);
  const sharePart = 0.2 * Math.min(shareRate, 1);
  const score = Math.max(0, Math.min(100, Math.round((awarenessPart + engagementPart + savePart + sharePart) * 100 + recencyBonus)));
  const contributions = { awareness: awarenessPart, engagement: engagementPart, leads: savePart + sharePart };
  const bestKey = Object.entries(contributions).sort((a, b) => b[1] - a[1])[0][0];
  return { score, reach, likes, comments, saved, shares, engagementRate, saveRate, shareRate, ageDays, insightsMissing, bestKey };
}

function whyText(m) {
  const parts = [];
  if (m.bestKey === "awareness") parts.push(`This post reached ${m.reach.toLocaleString("en-IN")} accounts, the strongest reach among recent posts.`);
  else if (m.bestKey === "engagement") parts.push(`High engagement: about ${pct(m.engagementRate)}% of people reached liked, commented, saved or shared it.`);
  else parts.push(`Strong save and share rate (${pct(m.saveRate + m.shareRate)}% of reach) — people are bookmarking or passing this on, a good sign for messages and leads.`);
  if (m.ageDays < 30) parts.push("Still fresh, posted within the last 30 days.");
  if (m.insightsMissing) parts.push("Some insights are missing for this post, so the score may be an underestimate.");
  return parts.join(" ");
}

export function rankPosts(items) {
  const maxReach = Math.max(0, ...items.map((item) => numOr0(item.insights?.reach)));
  const scored = items.map((item) => {
    const m = scorePost(item, maxReach);
    return {
      id: item.id, caption: String(item.caption || "").slice(0, 600), permalink: item.permalink || "",
      thumbnail: item.thumbnail_url || item.media_url || "", mediaType: item.media_type || "",
      metrics: {
        reach: m.reach, likes: m.likes, comments: m.comments, saved: m.saved, shares: m.shares,
        engagementRatePct: pct(m.engagementRate), saveRatePct: pct(m.saveRate), shareRatePct: pct(m.shareRate),
        ageDays: Math.round(m.ageDays),
      },
      score: m.score, why: whyText(m), bestObjective: OBJECTIVE_LABEL[m.bestKey], insightsMissing: m.insightsMissing,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored;
}
