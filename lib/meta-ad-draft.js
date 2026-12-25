// Turns an Instagram post into an ad draft. Everything is created PAUSED and
// this app has no way to start it, so nothing is spent until a person turns it
// on in Meta Ads Manager.
import { instagramText as clean } from "./instagram-connect.js";
import { getAdsSource, minorUnits } from "./meta-ad-accounts.js";
import { graphRequest, metaVersion } from "../functions/api/meta/_shared.js";

export const GOALS = {
  views: { label: "More people see it", objective: "OUTCOME_AWARENESS", optimization: "REACH" },
  engagement: { label: "More likes and comments", objective: "OUTCOME_ENGAGEMENT", optimization: "POST_ENGAGEMENT", destination: "ON_POST" },
};
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

export function readDraft(body) {
  const igUserId = String(body?.igUserId || ""), mediaId = String(body?.mediaId || "");
  if (!/^\d{1,40}$/.test(igUserId) || !/^\d{1,40}$/.test(mediaId)) throw fail("Choose an Instagram post");
  const goal = GOALS[body.goal] ? body.goal : null;
  if (!goal) throw fail("Choose what you want from the ad");
  const daily = Number(body.daily), days = Number(body.days), ageMin = Number(body.ageMin), ageMax = Number(body.ageMax);
  if (!Number.isFinite(daily) || daily <= 0 || daily > 100000) throw fail("Enter a daily budget");
  if (!Number.isInteger(days) || days < 1 || days > 30) throw fail("Choose 1 to 30 days");
  if (!Number.isInteger(ageMin) || !Number.isInteger(ageMax) || ageMin < 18 || ageMax > 65 || ageMin > ageMax) throw fail("Ages must be between 18 and 65");
  return { igUserId, mediaId, goal, daily, days, ageMin, ageMax, place: body.place === "IN" ? "IN" : "TN", name: clean(body.name, 80) || "Instagram post" };
}

// Meta needs a Page identity behind every ad. Instagram accounts without a
// Facebook Page have a hidden one that Meta manages.
async function pageFor(version, account, igUserId, token) {
  try {
    const list = await graphRequest(version, `${account.id}/connected_instagram_accounts_with_iabp`, { fields: "id,iabp_id", limit: 50, access_token: token });
    const row = (list?.data || []).find((item) => String(item.id) === igUserId);
    if (/^\d+$/.test(String(row?.iabp_id || ""))) return String(row.iabp_id);
  } catch { /* Not offered for this account: look for a normal Page. */ }
  try {
    const pages = await graphRequest(version, `${account.id}/promote_pages`, { fields: "id,instagram_business_account{id}", limit: 50, access_token: token });
    const row = (pages?.data || []).find((item) => String(item.instagram_business_account?.id || "") === igUserId);
    if (row?.id) return String(row.id);
  } catch { /* Explained below. */ }
  throw fail("Meta needs a Facebook Page linked to this Instagram account before it can be advertised. Link one in Instagram (Edit profile, then Page), connect again and retry.", 409);
}

export async function createPausedAd(env, draft, now = Date.now()) {
  const version = metaVersion(env), source = await getAdsSource(env, draft.igUserId);
  if (!source) throw fail("Connect an ad account first", 409);
  if (!source.token) throw fail("The chosen ad account was not shared for this Instagram account. Connect this Instagram account again and tick the ad account.", 409);
  const { account, token } = source, act = account.id, units = minorUnits(account.currency);
  if (account.status && account.status !== 1) throw fail("Meta says this ad account is not active. Open Meta Ads Manager to see why.", 409);
  if (account.minDaily && draft.daily < account.minDaily) throw fail(`Meta's minimum for this account is ${account.minDaily} ${account.currency} a day`);
  const get = (path, params) => graphRequest(version, path, { ...params, access_token: token });
  const post = async (path, params) => {
    const made = await graphRequest(version, path, { ...params, access_token: token }, "POST");
    if (!made?.id) throw fail("Meta did not confirm the ad", 502);
    return String(made.id);
  };

  const media = await get(draft.mediaId, { fields: "id,boost_eligibility_info" }).catch(() => null);
  const eligible = media?.boost_eligibility_info;
  if (eligible && eligible.eligible_to_boost === false) throw fail(`Instagram does not allow this post as an ad${eligible.boost_ineligible_reason ? `: ${clean(eligible.boost_ineligible_reason, 160)}` : ". Posts with popular music are often refused."}`, 409);

  const page = await pageFor(version, account, draft.igUserId, token);
  let geo = { countries: ["IN"] };
  if (draft.place === "TN") {
    const found = await get("search", { type: "adgeolocation", location_types: JSON.stringify(["region"]), country_code: "IN", q: "Tamil Nadu", limit: 5 });
    const region = (found?.data || []).find((item) => item.key && item.country_code === "IN" && /^tamil nadu$/i.test(String(item.name)));
    if (!region) throw fail("Meta could not find Tamil Nadu. Choose All India instead.", 502);
    geo = { regions: [{ key: String(region.key) }] };
  }
  const goal = GOALS[draft.goal], title = `${draft.name} (AI Admission Recovery)`;
  const creative = await post(`${act}/adcreatives`, { name: title, object_id: page, instagram_user_id: draft.igUserId, source_instagram_media_id: draft.mediaId });
  const campaign = await post(`${act}/campaigns`, { name: title, objective: goal.objective, status: "PAUSED", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false" });
  try {
    const adset = await post(`${act}/adsets`, {
      name: title, campaign_id: campaign, status: "PAUSED", daily_budget: Math.round(draft.daily * units), billing_event: "IMPRESSIONS",
      optimization_goal: goal.optimization, bid_strategy: "LOWEST_COST_WITHOUT_CAP", destination_type: goal.destination,
      promoted_object: goal.destination ? undefined : JSON.stringify({ page_id: page }),
      end_time: new Date(now + draft.days * 86400000).toISOString(),
      targeting: JSON.stringify({ geo_locations: geo, age_min: draft.ageMin, age_max: draft.ageMax, publisher_platforms: ["instagram"], targeting_automation: { advantage_audience: 0 } }),
    });
    const ad = await post(`${act}/ads`, { name: title, adset_id: adset, creative: JSON.stringify({ creative_id: creative }), status: "PAUSED" });
    return { campaign, adset, ad, link: `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${account.number}&selected_campaign_ids=${campaign}` };
  } catch (error) {
    // Do not leave half an ad behind.
    await graphRequest(version, campaign, { access_token: token }, "DELETE").catch(() => {});
    throw error;
  }
}
