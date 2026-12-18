# AI Admission Recovery

A single-company admissions workspace for Meta Ads lead capture and admissions follow-up. Approved staff sign in with Google. Administrators connect the company’s Meta Page, ad account, and Instagram professional account. Meta lead forms, Page and Instagram conversations, read-only ad reporting, and the admissions pipeline are managed in one Cloudflare D1-backed workspace. Campaign editing and publishing still happen in Meta Ads Manager.

## Required access model

- Add each staff member’s exact Google email to `ALLOWED_EMAILS` in Cloudflare Pages. Separate emails with commas. Everyone on this list can sign in and use the admissions workspace.
- Add only the integration owners to `ADMIN_EMAILS`, also comma-separated. Admin access is needed to connect Meta assets and change integrations. These accounts must also appear in `ALLOWED_EMAILS`.
- Staff sign in from the app’s **Continue with Google** screen. Removing an email from `ALLOWED_EMAILS` blocks future sign-ins and expires their current session on its next request.
- Do not put real Google credentials in environment variables or source files. Google sign-in uses the Web Client ID and verified Google ID token; no client secret or Google Drive permission is needed.

## Meta Ads and Instagram connection

The Meta Page and ad account connection enables Meta lead forms, Messenger and read-only Ads reporting. If a professional Instagram account is linked to the Page, select it with those assets. Direct **Instagram API with Unified Login** is also available when the company connects Instagram without a Page.

For the direct connection, configure the Instagram Unified Login Business Login configuration, `META_APP_ID`, `INSTAGRAM_CONFIG_ID`, and `META_APP_SECRET` in Cloudflare Pages, then add `/api/instagram/callback` as the allowed redirect URI. Set `META_API_VERSION`, `TOKEN_ENC_KEY`, and `SESSION_SECRET` as described below. A listed admin can connect Instagram from **Meta setup**. For the full Meta Ads workflow, also configure the Meta System User and select the Page and ad account.

Instagram `comments` and `messages` webhook notifications are optional for the connection itself; the scheduled Instagram sync can poll for inbox activity. To use webhooks, configure the `/api/webhooks/instagram` callback and a `META_VERIFY_TOKEN` in Meta and Cloudflare. The app should still allow account connection without that webhook-only token.

Ad Studio also builds a shared 30-day admissions content calendar from the institute profile. It does not require Instagram authorization, invent performance claims, or publish posts. Review course and exam details before publishing and get permission before using identifiable student footage.

## Services and URLs

- Pages project: `ai-admission-recovery`
- Expected production URL: **https://ai-admission-recovery.pages.dev**. Confirm the canonical URL in the Pages project overview after the first deployment; use that exact URL in Google and Meta if Cloudflare assigns a different one.
- Pages Functions: `/api/...`
- Optional Instagram webhook callback: `https://ai-admission-recovery.pages.dev/api/webhooks/instagram`

The companion Worker polls Instagram inbox activity and syncs Meta Page leads, Instagram post likes/comments, and Ads snapshots. Pages itself does not run Cron Triggers, so `backup-worker/` uses the same D1 database.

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

In **Cloudflare Pages → Settings → Variables and Secrets**, add the required Google variables for **Production** and **Preview** as appropriate, then redeploy. Keep the staff list limited to approved work accounts. Use individual email addresses where practical; an `@example.com` domain rule grants access to every matching account.

| Variable | Type | Value |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Text | Google Web client ID |
| `ALLOWED_EMAILS` | Text | Required comma-separated staff emails, e.g. `you@example.com,counsellor@example.com`; `@example.com` allows the whole domain |
| `SESSION_SECRET` | Secret | Random value of at least 32 characters |

Also set `ADMIN_EMAILS` as a comma-separated list of the integration administrators. Each address must also be present in `ALLOWED_EMAILS`.

Generate a session secret locally, for example in PowerShell:

```powershell
[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

Store the result directly as the Cloudflare `SESSION_SECRET` secret. Never put it in a committed file. Add the same variable names to local `.dev.vars` for local auth, with local-only values.

The session cookie is HttpOnly and signed. Every API route checks the signed-in email against `ALLOWED_EMAILS`; an empty allowlist disables sign-in. Google tokens and subsequent sessions require a verified email claim.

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

## 5. Configure Meta System User access and connect company assets

In [Meta for Developers](https://developers.facebook.com/):

1. Create a Business app for the company and add **Webhooks**. In Business Settings, create a **System User**, assign it the company Page, linked Instagram professional account, and ad account, then generate a System User token for this Meta app.
2. Grant the System User the permissions used by the app: `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`, `pages_messaging`, `pages_manage_ads`, `leads_retrieval`, `instagram_basic`, `instagram_manage_messages`, `ads_read`, `ads_management`, and `business_management`. Some permissions/features require Business Verification and Meta App Review. The System User token is server-side only; do not paste it into the site or browser.
3. In Cloudflare Pages → **Settings → Variables and Secrets**, configure:

   | Variable | Type | Purpose |
   |---|---|---|
   | `ADMIN_EMAILS` | Text | Comma-separated admin emails; each must also be allowed by `ALLOWED_EMAILS` |
   | `META_SYSTEM_TOKEN` | Secret | System User access token |
   | `META_APP_SECRET` | Secret | Webhook signature verification and Meta deletion callback |
   | `META_API_VERSION` | Text | A currently supported Graph API version, for example `vXX.0` |
   | `TOKEN_ENC_KEY` | Secret | 32 random bytes encoded as 64 hexadecimal characters |

   Generate an encryption key locally (do not put it in source control):

   ```powershell
   [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
   ```

   Store the result as a Cloudflare **Secret** named `TOKEN_ENC_KEY`. Set the same key as a secret on the backup Worker. The selected Page token is encrypted with AES-GCM before it is written to D1; the System User token stays only in Cloudflare environment secrets and is never sent to the browser. Keep the key backed up securely because losing it makes the stored Page token unreadable. Do not change it without reconnecting Meta.

4. Connect the company Facebook Page to the business and link the professional (Business or Creator) Instagram account to that Page in Meta Business Suite. In Instagram’s **Settings → Messages and story replies → Message controls → Connected tools**, enable connected-tool access if Meta presents that setting.
5. Sign into the app with an email in both `ALLOWED_EMAILS` and `ADMIN_EMAILS`, open **Meta setup**, refresh assets, and select the Page, linked Instagram account, and ad account. The Page access token is encrypted in D1 with `TOKEN_ENC_KEY`; the System User token remains in Cloudflare only. Review the health check for token validity, permissions, webhook subscription, and sync times. If using a directly connected Instagram account, select it instead of the Page-linked Instagram account; it can be used for Instagram inbox and content, while Page lead forms and Meta Ads reporting require the Page and ad account.
6. In the Meta app’s **Webhooks**, configure the callback `https://ai-admission-recovery.pages.dev/api/webhooks/meta`, enter the same `META_VERIFY_TOKEN`, subscribe Page fields `leadgen` and `messages` (optionally `messaging_postbacks`), and subscribe the app to the Page. Also subscribe the Instagram object to `messages`. Meta POST events are checked against `X-Hub-Signature-256` with `META_APP_SECRET`. The **Subscribe webhooks** button subscribes the selected Page to all three Page fields.
7. Set `META_API_VERSION` to a version currently supported by Meta; Pages Functions and the scheduled Worker use the same value. Facebook Login for Business is disabled by default. To enable the retained multi-business login flow later, set `FEATURE_FB_LOGIN=true` and configure `META_APP_ID` and `META_LOGIN_CONFIG_ID`.

8. Add the production URLs in the Meta app dashboard: set **Privacy Policy URL** to `https://ai-admission-recovery.pages.dev/privacy/`, **Data Deletion Request URL** to `https://ai-admission-recovery.pages.dev/api/data-deletion`, and the Page webhook callback to `https://ai-admission-recovery.pages.dev/api/webhooks/meta`. These use the same production hostname as Pages; replace it everywhere if the Pages overview shows a different canonical hostname. Meta requires a privacy policy and data-deletion URL/callback before publishing an app. The signed deletion callback removes Messenger/Instagram conversation records matching the Meta user ID in the signed request; it does not erase other students’ records or company-wide analytics, ad reports, or integration settings. The returned status URL is `https://ai-admission-recovery.pages.dev/data-deletion/?code=...`.

Test lead forms with Meta’s **Lead Ads Testing Tool** and the webhook test button. Confirm the lead’s `ad_id`, `form_id`, campaign and fields appear, and repeated webhook delivery does not create duplicates. Send a Facebook Page message and an Instagram DM from a separate test account and confirm each appears as an inbox lead.

Messenger and Instagram replies use Meta’s Send API only while the student’s last inbound message is less than 24 hours old. The UI disables sending after that window and the server enforces the same limit. WhatsApp remains a `wa.me` click-to-chat link and is not connected to the WhatsApp Cloud API.

## Instagram API with Unified Login (no Facebook Page required)

This flow connects an Instagram professional account directly, without linking a Facebook Page, using Meta's **Instagram API with Unified Login**. (Meta no longer offers "Instagram API with Instagram Login" to new apps; Unified Login issues a Business Integration System User token through the standard Facebook OAuth dialog instead.)

1. In [Meta for Developers](https://developers.facebook.com/), on the app (ID `1977170896999743`), add the **Instagram API with Unified Login** product and create a Business Login configuration. Note its **Configuration ID** (`2539466506581491`) — this is `INSTAGRAM_CONFIG_ID`.
2. In the Business Login configuration, request `instagram_basic`, `instagram_manage_messages`, and `instagram_manage_comments`. The app reads post like and comment counts from the Instagram media list and does not request account-level Instagram insights.
3. Add OAuth redirect URI `https://ai-admission-recovery.pages.dev/api/instagram/callback` to the configuration's allowed redirect URIs.
4. In Cloudflare Pages → **Settings → Variables and Secrets**, configure `META_APP_ID` and `INSTAGRAM_CONFIG_ID` as Text variables, and `META_APP_SECRET` as a Secret. Add `META_VERIFY_TOKEN` only if using Meta webhooks. Access tokens are AES-GCM encrypted with `TOKEN_ENC_KEY` before being written to the `instagram_accounts` D1 table; they are never sent to the browser.
5. Sign in with an email in both `ALLOWED_EMAILS` and `ADMIN_EMAILS`, open **Meta setup**, and use **Connect Instagram** to authorize. The flow redirects to `https://www.facebook.com/v{META_API_VERSION}/dialog/oauth` with `client_id`, `config_id`, and a signed CSRF state — no `scope` parameter (the configuration determines granted permissions). The callback exchanges the code at `https://graph.facebook.com/v{META_API_VERSION}/oauth/access_token`, checks the granted scopes and expiry, then lists `/me/assigned_instagram_accounts` and saves the first assigned account. **Disconnect** best-effort revokes the Graph permission grant and removes the stored row.
6. (Optional) In the app's **Webhooks**, configure the callback `https://ai-admission-recovery.pages.dev/api/webhooks/instagram`, set `META_VERIFY_TOKEN` in Pages, and subscribe to `messages` and `comments`. POST events are checked against `X-Hub-Signature-256` using `META_APP_SECRET`. Without webhooks, the scheduled Worker polls for inbox activity.

`GET /api/instagram/media` returns recent post captions, media types, permalinks, timestamps, likes and comments, cached in D1 for 30 minutes. Analytics compares posts published inside the selected 7- or 30-day window, using each post's latest collected snapshot in that window. The daily chart uses the latest snapshot per post on each collected date. Counts are cumulative, not newly gained on that date. Facebook Page posts contribute like/reaction counts only; Instagram posts contribute likes and comments. History starts when the first snapshot is collected; the UI reports the start date and will show gaps where the Worker did not run. The app does not show unsupported follower, reach, view, save, share, or posting-time metrics.

## Optional: deploy the sync Worker

Pages cannot run a Cron Trigger. This companion Worker polls Instagram inbox activity, reads Meta Page lead forms, and refreshes Ads/Analytics snapshots for selected Meta assets.

After replacing the database ID in `backup-worker/wrangler.toml`, deploy from the repository root. The Worker can poll Instagram inbox activity and refresh Meta lead and Ads snapshots:

```sh
npx wrangler deploy --config backup-worker/wrangler.toml
npx wrangler secret put TOKEN_ENC_KEY --config backup-worker/wrangler.toml
npx wrangler secret put META_SYSTEM_TOKEN --config backup-worker/wrangler.toml
```

Paste the same encryption key stored for Pages and the company System User token when prompted. In the Worker’s **Settings → Variables**, set `META_API_VERSION` to the same supported version as Pages. Instagram inbox polling requires the Instagram token and D1 binding. Meta Page lead backup requires the selected Page; Ads snapshots require a selected ad account. Confirm the schedules suit your deployment and check logs for sync status without tokens or lead details.

## 8. Check the deployed app

1. Visit the production Pages URL in a private browser window and sign in with an approved Google account. Confirm admissions data loads and edits persist after reload.
2. Sign in with a Google account absent from `ALLOWED_EMAILS`; confirm access is denied.
3. Sign in as a staff email in `ALLOWED_EMAILS` but not `ADMIN_EMAILS`; confirm admissions workflows and Instagram inbox access work, while account connection controls are restricted. Sign in as an admin and confirm setup controls appear.
4. Open **Meta setup**, refresh assets, select the company Page, linked Instagram account and ad account, then save. Confirm Analytics loads, send a DM and a comment to the account, confirm each appears as a lead, and reply from the lead drawer. If the company Instagram is not linked to a Page, use **Connect Instagram** in the same setup view.
5. Test Page lead backup, Ads and Analytics schedules.
6. Confirm no secret was added to Git: `git status --short` should not list `.dev.vars`.

## 9. Local secrets and API checks

`.dev.vars.example` lists the local variable names. Copy it to `.dev.vars`, fill it with local test values, then run `npx wrangler pages dev`. The app’s local D1 database is separate from production; apply migrations with `npx wrangler d1 migrations apply DB --local`.

Useful checks:

```sh
curl http://127.0.0.1:8788/api/config
curl -i http://127.0.0.1:8788/api/me
```

`/api/me` returns 401 without a valid session. AI reply suggestions use the built-in rule-based helper unless `ANTHROPIC_API_KEY` is configured for the optional assistant service.

## Deployment checklist

- [ ] Create D1, replace the placeholder ID in both Wrangler files, apply remote migrations, and bind `DB` to the Pages project.
- [ ] Deploy Pages and confirm its canonical URL. Current expected URL from this project name: **https://ai-admission-recovery.pages.dev**. Use the actual URL shown in the Cloudflare Pages overview if it differs.
- [ ] Create the Google Web client and add that exact URL as an authorized JavaScript origin; set `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`, and `SESSION_SECRET` in Cloudflare.
- [ ] Add all approved staff emails to `ALLOWED_EMAILS`; add only integration owners to `ADMIN_EMAILS`.
- [ ] Configure Meta System User access, Page and ad account assets, `META_SYSTEM_TOKEN`, `META_APP_SECRET`, `META_API_VERSION`, and `TOKEN_ENC_KEY`; configure direct Instagram Unified Login only if no company Page is linked.
- [ ] Sign in as a listed admin and connect the company Meta Page, ad account and Instagram professional account.
- [ ] Submit a test Meta lead form, receive a test message, and confirm Ads reporting loads for the selected ad account.
- [ ] (Optional) Enable Instagram webhooks by configuring the callback and `META_VERIFY_TOKEN` in Meta and Cloudflare; scheduled polling remains available.
- [ ] Test Google sign-in for approved staff and rejection of unlisted accounts; verify Meta asset access and staff/admin boundaries.
