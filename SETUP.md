# AI Admission Recovery

A single-company lead manager for admissions teams. It stores leads and conversations in Cloudflare D1, signs staff in with Google, accepts Website, Google Ads and Meta leads, and polls the connected Meta Page for missed lead form webhooks.

## Services and URLs

- Pages project: `ai-admission-recovery`
- Expected production URL: **https://ai-admission-recovery.pages.dev**. Confirm the canonical URL in the Pages project overview after the first deployment; use that exact URL in Google and Meta if Cloudflare assigns a different one.
- Pages Functions: `/api/...`
- Meta webhook callback: `https://ai-admission-recovery.pages.dev/api/webhooks/meta`
- Google Ads lead form webhook: `https://ai-admission-recovery.pages.dev/api/webhooks/google-ads`
- Website form endpoint: `https://ai-admission-recovery.pages.dev/api/webhooks/website`

The companion Worker runs a Meta lead backup every 30 minutes and refreshes Analytics and Ads snapshots every 3 hours. Pages itself does not run Cron Triggers, so `backup-worker/` uses the same D1 database.

## 1. Create the D1 database and deploy Pages

Install a current Node.js LTS release, sign in to Wrangler, and from the repository root run:

```sh
npx wrangler login
npx wrangler d1 create ai-admission-recovery
```

Copy the `database_id` printed by Wrangler into **both** `wrangler.toml` and `backup-worker/wrangler.toml`, replacing `00000000-0000-0000-0000-000000000000`. Keep the binding name `DB` and database name the same in both files. The placeholder ID only supports local development; remote deployment requires the ID returned by your account.

Apply the schema to the remote database:

```sh
npx wrangler d1 migrations apply DB --remote
```

In Cloudflare **Workers & Pages → Create → Pages → Connect to Git**, choose this repository. Set framework preset to **None**, leave the build command empty, and set the build output directory to **`public`**. Deploy. Check the Pages project overview for the real production URL. The configured project name normally gives `https://ai-admission-recovery.pages.dev`.

In the Pages project, open **Settings → Functions → D1 database bindings** and bind variable `DB` to the `ai-admission-recovery` database. The `[[d1_databases]]` entry in `wrangler.toml` is used for local Wrangler and deployments that read this config; confirm the dashboard binding for the Pages project too.

For local development:

```sh
Copy-Item .dev.vars.example .dev.vars
npx wrangler d1 migrations apply DB --local
npx wrangler pages dev
```

Fill `.dev.vars` locally before signing in. Never commit `.dev.vars` or paste actual secret values into source files.

## 2. Configure Google sign-in and the allowed staff list

In [Google Cloud Console](https://console.cloud.google.com/):

1. Create or choose a project.
2. Open **Google Auth Platform → Branding** (or the OAuth consent screen) and set the app name, support email, and contact email. Add the production site URL as the home page and `pages.dev` (or your custom domain) as an authorized domain.
3. Set the audience to **External**. While the app is in Testing, add staff under **Audience → Test users**. Publish the consent configuration when ready for staff outside that test list.
4. Open **Clients → Create client → Web application**. Add the production URL, with no trailing slash, under **Authorized JavaScript origins**. Also add any local origin you use, such as `http://localhost:8788`. Redirect URIs are not needed.
5. Copy the **Client ID** (ending in `.apps.googleusercontent.com`). Do not create or use a client secret. This app verifies Google ID-token signatures on the server through Google's public signing keys; it does not request Drive access.

In **Cloudflare Pages → Settings → Variables and Secrets**, add these for **Production** and **Preview** as appropriate, then redeploy:

| Variable | Type | Value |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Text | Google Web client ID |
| `ALLOWED_EMAILS` | Text | Required comma-separated staff emails, e.g. `you@example.com,counsellor@example.com`; `@example.com` allows the whole domain |
| `SESSION_SECRET` | Secret | Random value of at least 32 characters |
| `ANTHROPIC_API_KEY` | Secret | Optional; leave unset to use built-in rule-based replies |
| `ANTHROPIC_MODEL` | Text | Optional; defaults to `claude-haiku-5-5` |

Generate a session secret locally, for example in PowerShell:

```powershell
[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

Store the result directly as the Cloudflare `SESSION_SECRET` secret. Never put it in a committed file. Add the same variable names to local `.dev.vars` for local auth, with local-only values.

The session cookie is HttpOnly and signed. Every API route checks the signed-in email against `ALLOWED_EMAILS`; an empty allowlist disables sign-in.

## 3. Configure the Website form

Set `WEBSITE_WEBHOOK_SECRET` as a Cloudflare **Secret** (at least 24 characters). The endpoint accepts a JSON POST with `Authorization: Bearer <secret>` or `X-Webhook-Secret: <secret>` and these fields:

```json
{
  "submission_id": "site-form-unique-id",
  "name": "Student name",
  "phone": "+91...",
  "email": "student@example.com",
  "course": "NEET",
  "exam": "NEET",
  "classStage": "Class 11",
  "city": "Chennai",
  "message": "Please call me"
}
```

Name and at least one of phone/email are required. A `website` or `companyWebsite` honeypot field is accepted; if it is filled, the submission is acknowledged but discarded. Recent repeat contacts are also discarded. The `submission_id` makes retries idempotent.

Keep the shared secret on a trusted server or serverless form handler that forwards submissions to this endpoint. Do **not** embed it in public page JavaScript. A browser-only static form cannot keep a shared secret private.

## 4. Configure Google Ads lead form delivery

Set `GOOGLE_ADS_WEBHOOK_KEY` as a Cloudflare **Secret**. In Google Ads, open the Lead form asset’s webhook settings, set the webhook URL to:

`https://ai-admission-recovery.pages.dev/api/webhooks/google-ads`

and set its webhook key to the exact value stored in `GOOGLE_ADS_WEBHOOK_KEY`. Google sends `google_key`, `lead_id`, and `user_column_data`; the function maps `FULL_NAME` (or first/last), `PHONE_NUMBER`, and `EMAIL`. It records campaign and form IDs when Google includes them. Keep the webhook key secret in both systems.

Use Google Ads’ lead form webhook test action to send a test lead. Confirm the lead appears in the app within 10 seconds and that resending the same `lead_id` does not create a duplicate.

## 5. Configure Meta System User access and connect company assets

In [Meta for Developers](https://developers.facebook.com/):

1. Create a Business app for the company and add **Webhooks**. In Business Settings, create a **System User**, assign it the company Page, linked Instagram professional account, and ad account, then generate a System User token for this Meta app.
2. Grant the System User the permissions used by the app: `pages_show_list`, `pages_read_engagement`, `read_insights`, `pages_manage_metadata`, `pages_messaging`, `pages_manage_ads`, `leads_retrieval`, `instagram_basic`, `instagram_manage_insights`, `instagram_manage_messages`, `ads_read`, `ads_management`, and `business_management`. Some permissions/features require Business Verification and Meta App Review. The System User token is server-side only; do not paste it into the site or browser.
3. In Cloudflare Pages → **Settings → Variables and Secrets**, configure:

   | Variable | Type | Purpose |
   |---|---|---|
   | `ADMIN_EMAILS` | Text | Comma-separated admin emails; each must also be allowed by `ALLOWED_EMAILS` |
   | `META_SYSTEM_TOKEN` | Secret | System User access token |
   | `META_APP_SECRET` | Secret | Webhook signature verification and Meta deletion callback |
   | `META_VERIFY_TOKEN` | Secret | Shared webhook verification string |
   | `META_API_VERSION` | Text | A currently supported Graph API version, for example `vXX.0` |
   | `TOKEN_ENC_KEY` | Secret | 32 random bytes encoded as 64 hexadecimal characters |

   Generate an encryption key locally (do not put it in source control):

   ```powershell
   [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
   ```

   Store the result as a Cloudflare **Secret** named `TOKEN_ENC_KEY`. Set the same key as a secret on the backup Worker. The selected Page token is encrypted with AES-GCM before it is written to D1; the System User token stays only in Cloudflare environment secrets and is never sent to the browser. Keep the key backed up securely because losing it makes the stored Page token unreadable. Do not change it without reconnecting Meta.

4. Connect the company Facebook Page to the business and link the professional (Business or Creator) Instagram account to that Page in Meta Business Suite. In Instagram’s **Settings → Messages and story replies → Message controls → Connected tools**, enable connected-tool access if Meta presents that setting.
5. Sign into the app with an email in both `ALLOWED_EMAILS` and `ADMIN_EMAILS`, open **Connect Meta**, refresh assets, and select the Page, its linked Instagram account, and the ad account. The Page access token is encrypted in D1 with `TOKEN_ENC_KEY`; the System User token remains in Cloudflare only. Review the health check for token validity, permissions, webhook subscription, and sync times.
6. In the Meta app’s **Webhooks**, configure the callback `https://ai-admission-recovery.pages.dev/api/webhooks/meta`, enter the same `META_VERIFY_TOKEN`, subscribe Page fields `leadgen` and `messages` (optionally `messaging_postbacks`), and subscribe the app to the Page. Also subscribe the Instagram object to `messages`. Meta POST events are checked against `X-Hub-Signature-256` with `META_APP_SECRET`. The **Subscribe webhooks** button subscribes the selected Page to all three Page fields.
7. Set `META_API_VERSION` to a version currently supported by Meta; Pages Functions and the scheduled Worker use the same value. Facebook Login for Business is disabled by default. To enable the retained multi-business login flow later, set `FEATURE_FB_LOGIN=true` and configure `META_APP_ID` and `META_LOGIN_CONFIG_ID`.

8. Add the production URLs in the Meta app dashboard: set **Privacy Policy URL** to `https://ai-admission-recovery.pages.dev/privacy/`, **Data Deletion Request URL** to `https://ai-admission-recovery.pages.dev/api/data-deletion`, and the Page webhook callback to `https://ai-admission-recovery.pages.dev/api/webhooks/meta`. These use the same production hostname as Pages; replace it everywhere if the Pages overview shows a different canonical hostname. Meta requires a privacy policy and data-deletion URL/callback before publishing an app. The signed deletion callback removes Messenger/Instagram conversation records matching the Meta user ID in the signed request; it does not erase other students’ records or company-wide analytics, ad reports, or integration settings. The returned status URL is `https://ai-admission-recovery.pages.dev/data-deletion/?code=...`.

Test lead forms with Meta’s **Lead Ads Testing Tool** and the webhook test button. Confirm the lead’s `ad_id`, `form_id`, campaign and fields appear, and repeated webhook delivery does not create duplicates. Send a Facebook Page message and an Instagram DM from a separate test account and confirm each appears as an inbox lead.

Messenger and Instagram replies use Meta’s Send API only while the student’s last inbound message is less than 24 hours old. The UI disables sending after that window and the server enforces the same limit. WhatsApp remains a `wa.me` click-to-chat link and is not connected to the WhatsApp Cloud API.

## 5b. Connect Instagram with Instagram API with Unified Login (no Facebook Page required)

This is a separate, optional flow from the Meta System User setup above. It lets an admin connect an Instagram professional account directly — without linking a Facebook Page — using Meta's **Instagram API with Unified Login**. (Meta no longer offers "Instagram API with Instagram Login" to new apps; Unified Login issues a Business Integration System User token through the standard Facebook OAuth dialog instead.)

1. In [Meta for Developers](https://developers.facebook.com/), on the app (ID `1977170896999743`), add the **Instagram API with Unified Login** product and create a Business Login configuration. Note its **Configuration ID** (`2539466506581491`) — this is `INSTAGRAM_CONFIG_ID`.
2. In the Business Login configuration, request `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`, `instagram_content_publish`, `ads_read`, and `ads_management`. **`instagram_manage_insights` is not granted** — this app's configuration does not request it, so view/reach/profile-view metrics are unavailable and the API/UI show a "insights permission not granted" note instead of failing. Likes and comment counts still come from the media list fields, not insights.
3. Add OAuth redirect URI `https://ai-admission-recovery.pages.dev/api/instagram/callback` to the configuration's allowed redirect URIs.
4. In Cloudflare Pages → **Settings → Variables and Secrets**, `META_APP_ID`, `META_APP_SECRET`, and `META_VERIFY_TOKEN` are shared with the Meta System User setup above (no new secrets needed). `META_APP_ID` and `INSTAGRAM_CONFIG_ID` are also committed as plain `[vars]` in `wrangler.toml` for this project (`META_APP_ID = "1977170896999743"`, `INSTAGRAM_CONFIG_ID = "2539466506581491"`); for the deployed Pages project (not just local `wrangler pages dev`), add the same two as **Text** variables in the Pages dashboard, matching how the D1 binding is also set in both places. `META_APP_SECRET` and `META_VERIFY_TOKEN` stay Cloudflare **Secrets**, never committed. Access tokens are AES-GCM encrypted with `TOKEN_ENC_KEY` before being written to the `instagram_accounts` D1 table; they are never sent to the browser.
5. Sign in with an email in both `ALLOWED_EMAILS` and `ADMIN_EMAILS`, open **Connect Meta**, and use the **Connect Instagram** card to authorize. The flow redirects to `https://www.facebook.com/v{META_API_VERSION}/dialog/oauth` with `client_id`, `config_id`, and a signed CSRF state — no `scope` parameter (the configuration determines the granted permissions). The callback exchanges the code at `https://graph.facebook.com/v{META_API_VERSION}/oauth/access_token`, calls `debug_token` to record the granted scopes and expiry, then lists `/me/assigned_instagram_accounts` and saves the first assigned account. The resulting Business Integration System User token does not expire (`debug_token` reports `expires_at: 0`), so there is no refresh job. **Disconnect** best-effort revokes the Graph permission grant and removes the stored row.
6. In the app's **Webhooks**, configure the callback `https://ai-admission-recovery.pages.dev/api/webhooks/instagram`, enter the same `META_VERIFY_TOKEN`, and subscribe to `messages` and `comments`. POST events are checked against `X-Hub-Signature-256` using `META_APP_SECRET` (the app secret, not a separate Instagram-specific secret). Incoming DMs and comments are stored as leads/messages under `platform = 'instagram_login'`, independent of the Messenger/Page-linked Instagram inbox.

`GET /api/instagram/media` and `GET /api/instagram/insights` return recent posts (caption, media type, permalink, timestamp, like/comment counts from the media fields) and 7-/28-day account insights (reach, views, profile views, follower count), each cached in D1 for 30 minutes. Because `instagram_manage_insights` is not granted, both calls fail soft: the response includes `insightsAvailable`/`available: false` and a `note` explaining the missing permission, and the Analytics tab shows that note with em dashes in place of the unavailable numbers instead of erroring.

## 6. Deploy the Meta sync Worker

Pages cannot run a Cron Trigger. This companion Worker reads recent leads from the selected Page’s lead forms every 30 minutes and writes only leads not already in D1. It overlaps its watermark by two hours so delayed webhook/API delivery is retried safely.

After replacing the database ID in `backup-worker/wrangler.toml`, deploy from the repository root:

```sh
npx wrangler deploy --config backup-worker/wrangler.toml
npx wrangler secret put TOKEN_ENC_KEY --config backup-worker/wrangler.toml
npx wrangler secret put META_SYSTEM_TOKEN --config backup-worker/wrangler.toml
```

Paste the same encryption key stored for Pages and the company System User token when prompted. In the Worker’s **Settings → Variables**, set `META_API_VERSION` to the same currently supported version as Pages. The Worker reads the selected Page ID and decrypts its Page token from the same D1 `meta_connection` setting; it needs the System User token to read Ads Insights. Confirm **Triggers → Cron Triggers** shows `*/30 * * * *` (lead backup) and `0 */3 * * *` (Analytics and Ads). Check Worker logs for count-only sync results and errors; they must never include tokens or lead details. The lead backup’s first run looks back seven days. Webhooks remain the real-time lead path.

## 8. Test the whole app

1. Visit the production Pages URL in a private browser window and sign in with a Google account in `ALLOWED_EMAILS`. Confirm leads load and edits persist after reload.
2. Open the same app in another signed-in browser. A new lead or edit should appear within about 10 seconds.
3. Send test submissions through the Website endpoint and Google Ads lead form webhook; check source, name, phone, email and duplicate handling.
4. Use Meta’s lead form testing tool to create a test lead and confirm source, ad/form IDs and campaign are stored.
5. Send a Facebook Page message and an Instagram DM from a separate account; confirm each appears in the drawer and send a reply before 24 hours elapse. Confirm the UI/server refuse an expired reply.
6. Open **Analytics**, run **Refresh**, and confirm recent Instagram media, account metrics, Facebook post metrics, the views chart, and a sortable posts table appear. Unsupported metrics should remain blank without failing the rest of the snapshot.
7. Open **Ads**, refresh, and review the 7-, 30-, and 90-day Campaign, Ad set, and Ad reports. Confirm CRM leads/customers use `ad_id`, and the campaign links open Ads Manager. Verify there are no ad creation or editing controls in the portal.
8. Check both Worker schedules and confirm webhook lead duplicates are skipped. Review **Connect Meta → Recent admin activity** for selection, webhook subscription, and manual refresh actions.
9. Submit a test lead with Meta’s Lead Ads Testing Tool, send an Instagram DM from another account, check both Analytics and Ads tabs, then submit Meta’s data-deletion test request and open its returned status link.
10. Sign in as a non-admin email and confirm **Connect Meta** is hidden and its API returns 403. Sign in as an admin and confirm it appears.
11. Open **Connect Meta**, use **Connect Instagram**, and authorize a test Instagram Business account through the Facebook Business Login dialog. Confirm the status card shows the connected username, and that the Analytics tab's Instagram section loads recent posts with like/comment counts. Since `instagram_manage_insights` is not granted, confirm views/reach/profile-view figures show as "—" alongside the "insights permission not granted" note rather than an error. Send a DM and a comment to the connected account and confirm each appears as an `instagram_login` lead; reply from the lead drawer and confirm it sends. Confirm **Disconnect** removes the connection.
12. Confirm no secret was added to Git: `git status --short` should not list `.dev.vars`.

## 9. Local secrets and API checks

`.dev.vars.example` lists the local variable names. Copy it to `.dev.vars`, fill it with local test values, then run `npx wrangler pages dev`. The app’s local D1 database is separate from production; apply migrations with `npx wrangler d1 migrations apply DB --local`.

Useful checks:

```sh
curl http://127.0.0.1:8788/api/config
curl -i http://127.0.0.1:8788/api/me
curl http://127.0.0.1:8788/api/chat
```

`/api/me` returns 401 without a valid session. `/api/chat` reports whether optional Anthropic replies are configured. Without `ANTHROPIC_API_KEY`, the app uses its built-in rule-based replies. Anthropic API usage can cost money; leave the key unset to keep AI replies on the free built-in path.

## Deployment checklist

- [ ] Create D1, replace the placeholder ID in both Wrangler files, apply remote migrations, and bind `DB` to the Pages project.
- [ ] Deploy Pages and confirm its canonical URL. Current expected URL from this project name: **https://ai-admission-recovery.pages.dev**. Use the actual URL shown in the Cloudflare Pages overview if it differs.
- [ ] Create the Google Web client and add that exact URL as an authorized JavaScript origin; set `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`, and `SESSION_SECRET` in Cloudflare.
- [ ] Set a company System User token, Meta App Secret, verify token, supported Graph API version, and encryption key as Cloudflare secrets/variables. Add the admin email to both `ALLOWED_EMAILS` and `ADMIN_EMAILS`.
- [ ] In the Meta app, set Privacy Policy URL to `https://ai-admission-recovery.pages.dev/privacy/`, Data Deletion Request URL to `https://ai-admission-recovery.pages.dev/api/data-deletion`, and webhook callback to `https://ai-admission-recovery.pages.dev/api/webhooks/meta`; verify and replace the hostname if Pages assigned another canonical URL.
- [ ] Deploy the Worker, set the same D1 binding, `META_SYSTEM_TOKEN`, `TOKEN_ENC_KEY`, and `META_API_VERSION`, then verify the 30-minute and 3-hour Cron Triggers.
- [ ] Connect the company Page/Instagram/ad account; complete Business Verification and App Review for requested Meta permissions.
- [ ] (Optional) Set `META_APP_ID`/`INSTAGRAM_CONFIG_ID` (Pages dashboard Text vars, matching `wrangler.toml`), add the OAuth redirect and `/api/webhooks/instagram` callback in the Unified Login Business Login configuration, and connect an Instagram account via **Connect Meta → Connect Instagram**.
- [ ] Test sign-in, shared D1 updates, each lead source, both inboxes, 24-hour send limits, Analytics, Ads read-only links, data deletion, and backup deduplication.
