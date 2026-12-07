# AI Admission Recovery: Google sign-in + Google Drive storage (free)

**How it works**
- People sign in with Google's official **Sign in with Google** button and can choose any Google account.
- The first time, they tap **Connect Google Drive** and allow access once.
- Everything (leads, chats, follow-ups, setup) is saved in **their own Google Drive**, in a folder named `AI Admission Recovery`, file `admission-data.json`.
- The app uses Google's narrowest Drive permission (`drive.file`): it can only see the files it creates, nothing else in their Drive.
- The top bar shows **Saved to Drive**. Google's access lasts about an hour; after that a **Reconnect** button appears, and nothing is lost while you wait.

**What's free**

| Part | Cost |
|---|---|
| Hosting (Cloudflare Pages) | Free |
| Google sign-in and Drive API | Free; data uses each person's own Drive space |
| AI replies (Claude API) | **Not free**, billed per use. Optional: without a key the chat uses built-in replies and everything else works. |

**Files**
```
public/index.html       the whole app
functions/api/config.js gives the page your Google Client ID
functions/api/me.js     optional: only allow certain emails
functions/api/chat.js   optional: AI replies (needs ANTHROPIC_API_KEY)
lib/verify.js           checks Google sign-in on the server
```

---

## Step 1: Put the files on GitHub (5 min)
1. Go to github.com, then **New repository**, name it `admission-app` (Private is fine).
2. Click **uploading an existing file** and drag in the `public`, `functions` and `lib` folders and `SETUP.md`. Click **Commit changes**.

## Step 2: Host it free on Cloudflare Pages (5 min)
1. Sign up at dash.cloudflare.com (free).
2. Go to **Workers & Pages → Create → Pages → Connect to Git** and choose `admission-app`.
3. Build settings:
   - Framework preset: **None**
   - Build command: *(leave empty)*
   - Build output directory: **`public`**
4. Click **Save and Deploy**. You get an address like `https://admission-app.pages.dev`. Note it down; it's `YOUR-SITE` below.

## Step 3: Create the Google sign-in (10 min)
Use console.cloud.google.com, signed in with whichever Google account should **own** the app. It can be a different account from your everyday one.

1. **Create a project:** project picker → **New project** → `Admission App` → **Create**.
2. **Turn on Drive:** **APIs & Services → Library** → search **Google Drive API** → **Enable**.
3. **Consent screen:** **APIs & Services → OAuth consent screen** (or **Google Auth Platform**) → **Get started**:
   - App name, support email, Audience **External**, contact email → **Create**.
   - **Data Access → Add or remove scopes**: tick `.../auth/drive.file`, `openid` and `.../auth/userinfo.email` → **Update** → **Save**. All three are *non-sensitive*.
   - **Branding:** add your home page `https://YOUR-SITE` and authorized domain `pages.dev` (or your own domain).
4. **Client ID:** **Clients → Create client** → type **Web application**:
   - **Authorized JavaScript origins:** `https://YOUR-SITE` (exactly; no slash at the end).
   - Leave redirect URIs empty. They aren't needed.
   - **Create**, then copy the **Client ID** (ends with `.apps.googleusercontent.com`). You don't need the secret.
5. **Who can sign in:**
   - In **Testing** mode only the emails you add under **Audience → Test users** can sign in. Add yours to try it.
   - Then click **Publish app → In production**, so any Google account can sign in without being added as a test user.

## Step 4: Add settings in Cloudflare (2 min)
**Workers & Pages → admission-app → Settings → Variables and Secrets → Add** (Production):

| Name | Value | Needed? |
|---|---|---|
| `GOOGLE_CLIENT_ID` | the Client ID from step 3.4 | **Yes** |
| `ALLOWED_EMAILS` | e.g. `you@gmail.com,@yourinstitute.in` (`@domain` = whole domain) | Optional, to limit who can use it |
| `ANTHROPIC_API_KEY` | your Claude API key (type **Secret**) | Optional, for AI replies |
| `ANTHROPIC_MODEL` | `claude-sonnet-5-5` or `claude-haiku-5-5` (default Haiku: cheaper and faster) | Optional |

Then **Deployments → latest → ⋯ → Retry deployment**, so the new settings take effect.

## Step 5: Test
1. Open `https://YOUR-SITE` in an incognito window.
2. **Sign in with Google** → pick an account (or **Use another account**).
3. **Connect Google Drive** → allow, and keep the Drive box ticked.
4. Move a lead to a new stage and wait for **Saved to Drive**.
5. Open drive.google.com. A folder **AI Admission Recovery** should contain `admission-data.json`.
6. Reload the page. Your change is still there, loaded from Drive.

---

## Good to know
- **Each Google account has its own data.** A counsellor signing in with their own account gets their own separate file. To make the whole team work on **one shared file**, the next step is adding the Google Picker so a counsellor can open the owner's shared file. Ask Codex: *"Add Google Picker so a user can open an admission-data.json shared with them, and remember its file ID."*
- **Two tabs at once:** the last tab to save wins. Use one tab at a time.
- **Backups:** Drive keeps version history. Right-click the file in Drive → **Manage versions**.
- **Privacy:** student data sits in the institute's own Drive. Tell students and parents how you use their details (India's DPDP Act).
- **Why not Vercel's free plan?** Vercel's Hobby plan is for non-commercial personal use only; a business site needs its Pro plan. Cloudflare Pages' free plan has no such clause that I'm aware of, but check its current terms yourself.

## Fixes
| Problem | Fix |
|---|---|
| Google button shows **"origin not allowed"** or error 400 | Authorized JavaScript origin must be exactly `https://YOUR-SITE`. Wait 5 minutes after saving. |
| **Access blocked / app not verified** | Add the email under **Test users**, or **Publish app**. |
| Clicking **Connect Google Drive** does nothing | The browser blocked the pop-up: allow pop-ups for your site. |
| The app opens as **Demo** without sign-in | `GOOGLE_CLIENT_ID` is missing. Add it and redeploy. |
| **Drive session ended** in the top bar | Normal after about an hour. Tap **Reconnect**; unsaved changes are kept and saved. |
