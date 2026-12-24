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
| [`js/config.js`](js/config.js) | Supabase URL, publishable key and Google client ID. Follow "Supabase keys" in the root guide; never a secret key. |
| [`supabase/schema.sql`](supabase/schema.sql) | Tables, grants, row level security (RLS), share-link functions. |
| [`supabase/migrations/`](supabase/migrations/) | Incremental database changes. |

## How user info is stored

- **Login:** Google or GitHub only. Google normally gives the page a token, which `signInWithGoogle()`
  passes to Supabase; GitHub, and Google's fallback, redirect through Supabase (`signIn()`). The app never handles passwords.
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
2. `touch()` marks the project as unsaved. Text edits wait 600 ms for a pause in typing. A "pass" then
   compares the project with what the database is known to hold and sends only the differences.
3. `backend.js` sends the change through the Supabase library, which attaches the user's token.
4. The database checks ownership with RLS. The client sends no owner filter, so RLS is what keeps
   users' data apart.

**Failed saves** (details are in the "saving" comment in `store.js`):

- Each project is saved separately, one request at a time: project, notepad, new items (parents
  first), changed fields, deletes. There is no list of old requests, so a retry sends the newest values.
- No reply or a server error: retried after 1 s, 2 s, 4 s ... up to every 30 s. The request may have
  arrived anyway, so whatever it touched is sent again, even if the user has undone it since.
- Rejected by the database (such as a name that is too long): not retried until the user changes that
  value. It stays on screen and counts as unsaved; everything else is still saved.
- Changing an item or project that was deleted in another tab counts as rejected, so it is reported and
  stays unsaved instead of vanishing silently.
- `onError` gets one report per outage or rejection. `err.willRetry` tells which it is.
- Unsaved changes are kept only in memory. Closing the tab loses them, after a warning.
- Nothing is sent once the logged-in user differs from the one who loaded the data. `reset()` drops
  what is left and reports it. New projects also name their owner, so RLS refuses a mix-up.

To save a new kind of change, update `state`, then call `touch(projectId)`. A new project or item field
must also be added to `PROJECT_FIELDS` or `ITEM_FIELDS`, or it is never saved.

**Notepad saves** use a revision check: read the latest page, merge the changed blocks, and save only
if `notepad_rev` has not moved. Conflicts are retried up to 6 times, then like any failed save. There
is no limit on the number of lines, because a line missing from a save counts as deleted. Text is cut
to 4,000 characters per line.

Only lines that were added, removed, edited or moved are applied, not lines that merely shifted, so
other people's lines stay in their own section. This matters for privacy: a private line must not end up
under a shared heading. `keepUnseenPrivate()` in `store.js` enforces this for every merge, undo and redo: if
a change would show visitors a private line, or a new wording of one, that the person making the change
never had on screen, the heading above it stays a private heading. The rest of the change is applied, and
the person can repeat it once they have the line.

A project brought back by undo continues 1,000 revisions higher, so a visitor's old
page can't pass the check.

**Share-link visitors** have no table access when logged out. They use two database functions, both
of which check the link's token:

- `get_shared_project` returns the project, all its items and the shared notepad sections. Anyone with
  the link can read all of these without logging in, including "People with link" sections. This is
  intended.
- `save_shared_section` saves one section if it is shared with "can edit". "People with link" sections
  require login to edit; "Share with anyone" sections require only a typed name. The name shown for a
  logged-in visitor comes from their account, or is "Someone"; it is never their email.

**Sync:** only shared notepads refresh live, by polling every 15 seconds. Everything else needs a
reload. There is no offline cache.

## Known problems

Remove entries as they are fixed. UI problems are in [frontend/AGENTS.md](../frontend/AGENTS.md).

1. **Stored notepads can still hold emails.** `editedBy` and `doneBy` saved before 2026-12-24 may be an
   email. `shared_notepad()` returns those to visitors as "Someone", but the stored value is unchanged (the
   user's decision), so the owner's own requests and exports still contain it. Keep the filter in any new
   function that returns notepad blocks to visitors.
2. **Two tabs can hide folders.** Moving folder A into B in one tab and B into A in another leaves both,
   with their contents, unreachable in the app. The data is still in the database and in exports, but
   import skips it. Fix: refuse such moves in the database (a trigger), and show items without a
   reachable parent at the top level.
3. **Deleting a folder also deletes files added to it in another tab** since this one loaded, and undo
   doesn't bring those back. Needs a decision, such as checking the folder's contents first.
