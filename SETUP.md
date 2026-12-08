# AI Admission Recovery

A single-company lead manager for admissions teams. It stores leads and conversations in Cloudflare D1, signs staff in with Google, accepts Website, Google Ads and Meta leads, and polls the connected Meta Page for missed lead form webhooks.

## Services and URLs

- Pages project: `ai-admission-recovery`
- Expected production URL: **https://ai-admission-recovery.pages.dev**. Confirm the canonical URL in the Pages project overview after the first deployment; use that exact URL in Google and Meta if Cloudflare assigns a different one.
- Pages Functions: `/api/...`
- Meta webhook callback: `https://ai-admission-recovery.pages.dev/api/webhooks/meta`
- Google Ads lead form webhook: `https://ai-admission-recovery.pages.dev/api/webhooks/google-ads`
- Website form endpoint: `https://ai-admission-recovery.pages.dev/api/webhooks/website`

The Worker Cron Trigger is configured every 30 minutes. Pages itself does not run Cron Triggers, so `backup-worker/` is deployed as a small companion Worker using the same D1 database.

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

## 5. Create the Meta app and connect a Facebook Page

In [Meta for Developers](https://developers.facebook.com/):

1. Create a Business app for the company. Add the **Webhooks** product and configure its callback URL as `https://ai-admission-recovery.pages.dev/api/webhooks/meta`.
2. Set a random `META_VERIFY_TOKEN` in Cloudflare Pages. Enter the exact same value in the Meta webhook verification form. Subscribe the **Page** object to `leadgen` and `messages`; add `messaging_postbacks` if you want those events delivered too.
3. Copy the App Secret from **App settings → Basic** to the Pages **Secret** `META_APP_SECRET`. Meta POST deliveries are checked against `X-Hub-Signature-256` using this secret.
4. Connect the company Facebook Page to the Meta Business app. In the Page’s connected-app settings, subscribe the app to Page updates. Add the company’s Page ID as `META_PAGE_ID` in Cloudflare Pages.
5. Generate a Page access token for that app/Page with the permissions needed for the selected products and put it in the Pages **Secret** `META_PAGE_ACCESS_TOKEN`. It must remain valid; monitor/reissue it if Meta expires or revokes it.
6. Add these permissions to the app and complete Meta App Review and Business Verification when required for real leads and people who are not app-role testers: `leads_retrieval`, `pages_manage_ads`, `pages_messaging`, `instagram_manage_messages`. Also request the supporting Page access permissions used to discover/subscribe Pages, typically `pages_show_list`, `pages_read_engagement`, and `pages_manage_metadata`.
7. Set `META_GRAPH_VERSION` to a currently supported Graph API version (for example `v27.0` at the time this guide was written). The code uses that value for webhook lead lookups, message replies, and the scheduled backup.

The Meta lead webhook gets `leadgen_id`, then fetches the lead details from Graph and saves `ad_id`, `form_id`, campaign, and form fields. Test it with Meta’s **Lead Ads Testing Tool** and the webhook test button. Confirm the lead appears in the app and that a repeated delivery does not make a second lead.

## 6. Connect Instagram messaging

Use a professional Instagram account (Business or Creator) linked to the same Facebook Page. In Instagram’s **Settings → Messages and story replies → Message controls → Connected tools**, allow the Page/app to access messages if Meta presents that option.

In Meta **Webhooks**, subscribe the Instagram account/object to `messages` (and `messaging_postbacks` if needed) using the same callback URL and verify token. Subscribe the app to the Page as well. Confirm the Page token has `instagram_manage_messages` access and the app has passed any required review. Set the Instagram account to allow message access for connected tools. Send a DM from a separate test account; the conversation should appear under a new Instagram lead. Reply from the lead drawer while the 24-hour window is open.

Messenger and Instagram replies use Meta’s Send API only while the student’s last inbound message is less than 24 hours old. The UI disables sending after that window and the server enforces the same limit. WhatsApp remains a `wa.me` click-to-chat link and is not connected to the WhatsApp Cloud API.

## 7. Deploy the 30-minute Meta backup Worker

Pages cannot run a Cron Trigger. This companion Worker reads recent leads from the connected Page’s lead forms every 30 minutes and writes only leads not already in D1. It overlaps its watermark by two hours so delayed webhook/API delivery is retried safely.

After replacing the database ID in `backup-worker/wrangler.toml`, deploy from the repository root:

```sh
npx wrangler deploy --config backup-worker/wrangler.toml
npx wrangler secret put META_PAGE_ACCESS_TOKEN --config backup-worker/wrangler.toml
```

Paste the same Page token when prompted. In the Worker’s **Settings → Variables**, set `META_PAGE_ID` and `META_GRAPH_VERSION` to the same values as Pages. The Worker uses the same `DB` binding and `database_id`; do not create a second database. Confirm **Triggers → Cron Triggers** shows `*/30 * * * *`. Check Worker logs for `meta_backup_complete`; logs include counts only, not lead details. Its first run looks back seven days. Webhooks remain the real-time path.

## 8. Test the whole app

1. Visit the production Pages URL in a private browser window and sign in with a Google account in `ALLOWED_EMAILS`. Confirm leads load and edits persist after reload.
2. Open the same app in another signed-in browser. A new lead or edit should appear within about 10 seconds.
3. Send test submissions through the Website endpoint and Google Ads lead form webhook; check source, name, phone, email and duplicate handling.
4. Use Meta’s lead form testing tool to create a test lead and confirm source, ad/form IDs and campaign are stored.
5. Send a Facebook Page message and an Instagram DM from a separate account; confirm each appears in the drawer and send a reply before 24 hours elapse. Confirm the UI/server refuse an expired reply.
6. Check the Meta backup Worker’s first run and scheduled logs. A webhook-delivered lead should be skipped by the backup rather than duplicated.
7. Confirm no secret was added to Git: `git status --short` should not list `.dev.vars`.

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
- [ ] Add Website, Google Ads, and Meta webhook secrets and endpoints; connect the Page and linked professional Instagram account; complete Meta App Review as required.
- [ ] Deploy the backup Worker, set its Page ID and token, and verify the 30-minute Cron Trigger.
- [ ] Test sign-in, shared D1 updates, each lead source, both inboxes, 24-hour send limits, and backup deduplication.
