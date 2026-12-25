import { scoped } from "../../../lib/workspace.js";
import { getSession, json } from "../../../lib/verify.js";
import { getConnectedInstagram } from "../../../lib/instagram-connect.js";
import { getInstagramMedia } from "../../../lib/instagram-media.js";
import { rankPosts } from "../../../lib/adstudio-recommend.js";
import { requestedAccount } from "../instagram/_shared.js";

export async function onRequestGet({ request, env }) {
  env = await scoped(request, env);
  const user = await getSession(request, env);
  if (!user) return json(401, { error: "Sign in to continue" });
  if (!env.DB) return json(503, { error: "The D1 database is not configured" });
  const account = requestedAccount(request);
  const connected = await getConnectedInstagram(env.DB, env, account || undefined);
  if (!connected) return json(200, { connected: false, posts: [] });
  const force = new URL(request.url).searchParams.get("refresh") === "1";
  try {
    const media = await getInstagramMedia(env, { force, account: connected.igUserId });
    const posts = rankPosts(media.items || []);
    return json(200, {
      connected: true, igUserId: connected.igUserId, username: connected.username, posts, insightsAvailable: media.insightsAvailable,
      insightsNote: media.insightsNote || "", fetchedAt: media.fetchedAt,
    });
  } catch (error) {
    return json(502, { error: error.message || "Could not load Instagram posts" });
  }
}
