# Setting up login and cloud saving (Supabase)

ProjectPlanner stores projects in [Supabase](https://supabase.com) and logs people in with
Google or GitHub. This takes about 15 minutes, all on the free tier. Until it's done, the app
shows an "Almost ready: connect Supabase" screen.

## 1. Create a Supabase project

1. Sign up at supabase.com and click **New project**. Pick a name, a database password (store it
   somewhere safe; the app never needs it), and a region near you.
2. When it's ready, copy these from the dashboard:
   - the **Project URL**, e.g. `https://abcdefgh.supabase.co` (in the **Connect** dialog)
   - the **publishable** key, which starts with `sb_publishable_` (in **Settings → API Keys**; create one
     if there is none). **Never** a secret key (`sb_secret_`), and not the older `anon` or
     `service_role` keys, which start with `eyJ`.
3. Paste both into [`backend/js/config.js`](backend/js/config.js).

## 2. Create the database tables

1. In Supabase, open **SQL Editor → New query**.
2. Paste the whole of [`backend/supabase/schema.sql`](backend/supabase/schema.sql) and click **Run**.

This creates the `projects` and `items` tables and the security rules: people can only see and
change their own projects, and share links let visitors change nothing except notepad sections
the owner has shared as "can edit".

## 3. Tell Supabase where the app runs

**Authentication → URL Configuration**:
- **Site URL**: where the app lives, e.g. `http://localhost:5173` while developing
  (later, your real address such as `https://planner.example.com`).
- **Redirect URLs**: add the same address(es), e.g. `http://localhost:5173/**`.

Login sends people back to these addresses, so it fails if the address isn't listed.

## 4. Turn on GitHub login

1. On GitHub: **Settings → Developer settings → OAuth Apps → New OAuth App**.
   - Homepage URL: your Site URL.
   - Authorization callback URL: `https://<your-project-ref>.supabase.co/auth/v1/callback`
     (Supabase shows this exact URL on the GitHub provider page).
2. Copy the **Client ID**, generate a **Client secret**.
3. In Supabase: **Authentication → Sign In / Providers → GitHub** → enable it and paste both.

## 5. Turn on Google login

1. In [Google Cloud Console](https://console.cloud.google.com): create a project (or pick one),
   then **APIs & Services → OAuth consent screen**. Choose *External* and fill in the app name
   and your email.
2. **APIs & Services → Credentials → Create credentials → OAuth client ID** → *Web application*.
   - Authorized JavaScript origins: every address the app runs on, without a path. Google's button doesn't
     work on an address that isn't listed. For this project:
     `https://project-planner.io`, `https://www.project-planner.io`, `https://projectplanner-3fn.pages.dev`,
     `http://localhost:5173` and `http://localhost`.
   - Authorized redirect URIs: `https://<your-project-ref>.supabase.co/auth/v1/callback`
3. Copy the **Client ID** and **Client secret**.
4. In Supabase: **Authentication → Sign In / Providers → Google** → enable it and paste both.
5. Paste the **Client ID** (never the secret) into `googleClientId` in
   [`backend/js/config.js`](backend/js/config.js). The app then shows Google's own button, so people see your
   site's address when logging in, not Supabase's.

While the Google consent screen is in *Testing* mode, only Google accounts you add as test users
can log in. Publish it when you're ready for anyone.

## 6. Try it

```bash
python3 -m http.server 5173 --bind 127.0.0.1
```

Open http://localhost:5173, click **Create a new project**, and log in. If you had projects
saved in this browser from before accounts, a banner offers to move them into your account.
The original copy is kept in the browser as a backup.

## 7. Put it online (Cloudflare Pages)

The live site is https://project-planner.io (also reachable at
https://www.project-planner.io and https://projectplanner-3fn.pages.dev).
Cloudflare redeploys it on every push to `main`. It doesn't run the tests, so run `tests/run.sh` before pushing.

To set it up again, create a Pages project in the Cloudflare dashboard, connect the GitHub
repository, and use:

- **Production branch**: `main`
- **Framework preset**: None
- **Build command**:
  ```bash
  mkdir -p dist/frontend dist/backend && cp index.html privacy.html terms.html dist/ && cp -R frontend/css frontend/js dist/frontend/ && cp -R backend/js dist/backend/
  ```
- **Build output directory**: `dist`

The build command only copies the files the app needs, which keeps tests and notes off the site. If the
app starts using files from another folder, or gets a new page, add it to the command.

In the domain's **Caching → Configuration**, set **Browser Cache TTL** to **Respect Existing Headers**.
Otherwise browsers can keep old files for hours after a deploy and mix them with new ones.

To use your own domain, open the Pages project's **Custom domains** tab and add it there. If the domain
is in the same Cloudflare account, Cloudflare creates the DNS record and HTTPS certificate itself.

Then add the site's address in Supabase (step 3): set your main address as the **Site URL**, and add every
address people can log in from to the **Redirect URLs** with `/**` on the end. Keep `http://localhost:5173/**` there for development.

Pushing doesn't change the database. Run new files in `backend/supabase/migrations/` yourself in
Supabase's SQL Editor, oldest first.

## What's safe to commit

- `backend/js/config.js`: yes. The URL, publishable key and Google client ID are designed to be public, and the database rules
  decide what they can do.
- Secret keys (`sb_secret_`), the older `service_role` key, the database password and OAuth client
  secrets: never put these in the app or the repository. The full rule is in [AGENTS.md](AGENTS.md).
