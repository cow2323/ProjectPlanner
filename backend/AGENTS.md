# ProjectPlanner backend

How ProjectPlanner stores user info and makes requests. Written 2026-12-23 from the code in this
repo; the live Supabase project was not checked, so its settings may differ.

Read [the root AGENTS.md](../AGENTS.md) first: it has the ownership rules and the `Backend`/`Store`
contract. You own this folder. Don't edit `frontend/` or `index.html`.

ProjectPlanner has no server of its own. It is a static JavaScript site that talks directly to
Supabase (login, Postgres and its API). The access rules live in the database, so "backend" here means
the data layer that runs in the browser (`js/`) plus the SQL (`supabase/`).

## Where the code is

| File | Role |
|---|---|
| [`js/backend.js`](js/backend.js) | The only file that talks to Supabase. Converts camelCase objects to snake_case rows. |
| [`js/store.js`](js/store.js) | In-memory state, undo history, background saving. |
| [`js/config.js`](js/config.js) | Supabase URL and publishable key. Follow "Supabase keys" in the root guide; never a secret key. |
| [`supabase/schema.sql`](supabase/schema.sql) | Tables, grants, row level security (RLS), share-link functions. |
| [`supabase/migrations/`](supabase/migrations/) | Incremental database changes. |

## How user info is stored

- **Login:** Google or GitHub OAuth only. The app never handles passwords.
- **Profile:** there is no profile table. `userInfo()` in `backend.js` takes the ID, email, name and
  avatar from the Supabase session. `frontend/js/app.js` keeps them in memory as `ui.user`.
- **Session tokens:** `createClient` is called with no options, so the library's defaults apply. That
  should mean `localStorage` (inferred, not confirmed in this repo).
- **Projects, files and notepads:** the Postgres tables `projects` and `items`. `projects.owner_id`
  is the owner; items belong to a project. The notepad is `notepad_blocks` (JSON) plus `notepad_rev`.

Other browser storage, none of which logout clears:

| `localStorage` key | Contents |
|---|---|
| `projectplanner.ui.v1` | UI preferences |
| `projectplanner.tickName` | Name typed by a share-link visitor |
| `projectplanner.v1` | Projects made before accounts existed, until moved to an account |
| `projectplanner.v1.moved-backup` | Copy of those projects after the move |

## How requests are made

1. An edit updates the in-memory copy in `store.js` and shows on screen immediately.
2. Text edits wait 600 ms, then `persist()` saves in the background.
3. `backend.js` sends the change through the Supabase library, which attaches the user's token.
4. The database checks ownership with RLS. The client sends no owner filter, so RLS is what keeps
   users' data apart.

**Notepad saves** use a revision check: read the latest page, merge the changed blocks, and save only
if `notepad_rev` has not moved. Conflicts are retried up to 6 times.

**Share-link visitors** have no table access when logged out. They use two database functions, both
of which check the link's token:

- `get_shared_project` returns the project, all its items and the shared notepad sections.
- `save_shared_section` saves one section if it is shared with "can edit". "People with link" sections
  require login; "Share with anyone" sections require only a typed name.

**Sync:** only shared notepads refresh live, by polling every 15 seconds. Everything else needs a
reload. There is no offline cache.

## Known problems

As of 2026-12-23. Remove entries as they are fixed. UI problems are in
[frontend/AGENTS.md](../frontend/AGENTS.md).

1. **Failed saves are lost.** `flushItem` and `flushProject` in `js/store.js` remove an edit from the
   queue before sending it, and nothing retries it. The user sees an error, the edit stays on screen,
   and it disappears on reload. Notepad edits are less exposed: the next edit sends them again.
2. **"People with link" sections can be read without logging in.** The README says login is required,
   but the database enforces it only for editing. Ask the user which is intended before changing it.
3. **Large notepads can lose content.** `cleanBlocks` in `js/store.js` keeps only the first 600 lines.
   An owner's edit then deletes the rest from the database.
4. **Comments call share links read-only.** The one in `js/config.js` is out of date: shared notepad
   sections can be editable. `SETUP.md` says the same (coordinator's file).
