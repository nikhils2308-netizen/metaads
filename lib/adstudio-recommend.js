// Ranks recent posts using Instagram media-list counts available to this app.
const count = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);

export function rankPosts(items) {
  const scored = items.map((item) => {
    const likes = count(item.like_count ?? item.insights?.likes);
    const comments = count(item.comments_count ?? item.insights?.comments);
    const interactions = likes + comments;
    const ageDays = item.timestamp ? Math.max(0, (Date.now() - Date.parse(item.timestamp)) / 86400000) : 9999;
    return {
      id: item.id, caption: String(item.caption || "").slice(0, 600), permalink: item.permalink || "",
      thumbnail: item.thumbnail_url || item.media_url || "", mediaType: item.media_type || "",
      likes, comments, interactions, ageDays,
    };
  });
  const max = Math.max(1, ...scored.map((post) => post.interactions));
  for (const post of scored) {
    const engagement = post.interactions / max;
    const recency = post.ageDays < 30 ? (1 - post.ageDays / 30) : 0;
    post.score = Math.round(engagement * 85 + recency * 15);
    post.metrics = { likes: post.likes, comments: post.comments, interactions: post.interactions, ageDays: Math.round(post.ageDays) };
    post.bestObjective = "Engagement test";
    post.why = post.interactions
      ? `${post.likes.toLocaleString("en-IN")} likes and ${post.comments.toLocaleString("en-IN")} comments provide the available engagement signal. Compare results in Ads Manager before increasing spend.`
      : "No likes or comments were returned for this post. Check the post in Instagram before using it in an ad test.";
    delete post.likes; delete post.comments; delete post.interactions; delete post.ageDays;
  }
  return scored.sort((a, b) => b.score - a.score);
}
