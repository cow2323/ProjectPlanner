# ProjectPlanner: working in parallel

A static vanilla-JS site with Supabase as its backend. No build step, no package manager, no custom
server. The code is split so a frontend agent and a backend agent can work at the same time, with a tests
agent checking both.

## Who owns what

| Area | Owner | Guide |
|---|---|---|
| `frontend/`, `index.html` | frontend agent | [frontend/AGENTS.md](frontend/AGENTS.md) |
| `backend/` | backend agent | [backend/AGENTS.md](backend/AGENTS.md) |
| `tests/` | tests agent (reads and runs the app, never changes it) | [tests/AGENTS.md](tests/AGENTS.md) |
| This file, `README.md`, `SETUP.md`, `.claude/` | coordinator (the main session) | |

**Rules**
1. Edit only files you own. You may read everything.
2. If you need a change on the other side, don't make it. Put it in your final report: file,
   function, what should change, and why.
3. The contract below is fixed while both agents are working. Additions that keep existing callers
   working are fine; report them. Renaming, removing or changing the meaning of anything needs the
   coordinator to agree it first and update this file.
4. `index.html` loads scripts in dependency order as plain globals: `config`, `backend`, `icons`,
   `store`, `notepad`, `app`. A new backend script needs a tag there, so report it.
5. Both agents share one working copy, so a page reload can show the other's half-finished work.
   Before reporting a bug outside your area, check whether it is still there.

## Contract: what the frontend may use from the backend

The frontend calls only these two globals. It never uses `window.supabase` or the tables directly.
The backend never touches the DOM or calls `Notepad`, `FileTypes` or anything in `app.js`.

### `Backend` (`backend/js/backend.js`)

| Member | Result |
|---|---|
| `configured`, `problem` | boolean; `'missing-keys'`, `'library-not-loaded'` or `null` |
| `onAuthChange(fn)` | calls `fn(event, user)`; `user` is `{ id, email, name, avatar }` or `null` |
| `signIn(provider)`, `signOut()` | promise; rejects on failure. `signIn` leaves the page, through Supabase's address |
| `googleClientId` | client ID for Google's own login button, or `null` if there is none |
| `signInWithGoogle(token, nonce)` | promise; logs in on the page with a token from that button. Google gets the SHA-256 hash of `nonce` |
| `userId()` | current user's id, `null` when signed out, `undefined` until known |
| `fetchAll()` | promise of `{ projects, items, userId }` |
| `fetchShared(token)` | promise of `{ project, items }`, or `null` if the link is dead. `project.sharedNotepad` holds the shared blocks |
| `fetchNotepad(projectId)` | promise of `{ blocks, rev }` |
| `saveSharedSection(token, sectionId, blocks, baseRev, name)` | promise of `{ blocks, rev }`; rejects with `err.conflict === true` if someone saved first |

`Backend`'s other methods (`insertProject`, `updateItem`, `mutateNotepad`, ...) are for `Store` only.

### `Store` (`backend/js/store.js`)

Changes apply in memory at once, notify `onChange`, and save in the background. Save failures go to
`onError(err)`; they are not thrown to the caller. `err.willRetry` is true if the save is tried again by
itself, false if the user must change the value.

| Group | Members |
|---|---|
| Events | `onChange(fn)`, `onError(fn)` |
| Loading | `reset({ projects, items }, { writable, activeProjectId })` |
| Saving | `flushAll()`, `hasUnsaved()`, `whenSaved(timeout)` |
| History | `undo()`, `redo()`, `history()` → `{ canUndo, canRedo, undoLabel, redoLabel }` |
| Projects | `projects()`, `activeProject()`, `setActiveProject(id)`, `addProject(name)`, `renameProject(id, name)`, `setSharing(id, on)`, `deleteProject(id)` |
| Items | `item(id)`, `children(projectId, parentId)`, `path(id)`, `addItem({ projectId, parentId, type, name })`, `updateItem(id, patch)`, `deleteItem(id)`, `moveItem(id, newParentId)`, `bulkAdd(projectId, parentId, text)` |
| Progress | `progressOf(id)`, `isComputed(id)`, `projectStats(projectId)` |
| Notepad | `setNotepad(projectId, blocks, { label, coalesce, record })`, `refreshNotepad(projectId, blocks, rev)`, `setSharedNotepad(projectId, blocks, rev)`, `mergeBlocks(base, local, latest)` |
| Import/export | `exportProject(projectId)`, `importProject(data, { activate, undoable })`, `readLegacyLocal()`, `markLegacyMoved()` |

### Data shapes

- **Project:** `id`, `name`, `shareToken` (null = not shared), `notepadBlocks`, `notepadRev`,
  `createdAt`, `updatedAt` (ms). Older notepad fields, still read for conversion: `notes`, `todos`,
  `teamTodos`, `teamTickMode`, `teamRev`.
- **Item:** `id`, `projectId`, `parentId` (null = root), `type` (`'file'` or `'dir'`), `name`,
  `description`, `purpose`, `progress` (0-100), `icon` (null = automatic), `createdAt`, `updatedAt`.
- **Notepad block:** `id`, `type` (`'p'`, `'h'`, `'bullet'`, `'todo'`), `html`. To-dos add `done`,
  `doneBy`, `doneAt`. Headings add `share` (`'private'`, `'anyone'`, `'link'`), `access` (`'view'`,
  `'edit'`), `editedBy`, `editedAt`.

## Code style

Applies to all JavaScript in the project.

**Write functions as `const` arrow functions, with a descriptive comment as the first line of the
body** saying what the function does:

```js
const folderProgress = (files) => {
  // Averages the progress of every file in a folder, rounded to a whole percent.
  if (!files.length) return 0;
  return Math.round(files.reduce((sum, f) => sum + f.progress, 0) / files.length);
};
```

- Put the comment inside the body, not above the function. Use more `//` lines if one isn't enough.
- Describe the task and anything surprising (side effects, what `null` means), not the syntax.
- Every named function gets a comment, so give it a `{ }` body even if it is one line. Methods in a
  returned object keep their method form, with the comment first in the body.
- Short inline callbacks (`.map((f) => f.id)`, simple event handlers) don't need a comment.
- `const` functions can't be called before the line that defines them has run. When converting a
  `function` declaration, check that nothing calls it earlier while the script is loading.
- The app and the tests already follow this style, so match it in new code.

## Supabase keys

Keys must match [Supabase's API key guide](https://supabase.com/docs/guides/getting-started/api-keys#find-and-use-your-keys)
(read 2026-12-24). `tests/backend/keys.test.js` checks the rules marked ✓.

| Key | Looks like | In this project |
|---|---|---|
| Publishable | `sb_publishable_...` | ✓ The only key allowed, and only in `backend/js/config.js`. Public by design; row level security protects the data. |
| Secret (service key) | `sb_secret_...` | ✓ Never, in any file. It bypasses row level security, and this app has no server to keep it on. |
| Legacy `anon` and `service_role` | long JWT starting `eyJ` | ✓ Never. Supabase is retiring both in early 2027, and `service_role` bypasses row level security. |

- Get keys from **Settings → API Keys** in the Supabase dashboard.
- Every table needs row level security and explicit grants, because anyone can use the publishable key.
- If a feature needs a secret key, stop and ask the user. It would need server code first (such as a
  Supabase Edge Function), one key per component, sent only over HTTPS in the `apikey` header, never
  in a URL, the browser (even on localhost), source control, chat or email.
- Never print or log a key. Report its type and file, or at most 6 characters after the prefix.
- If a secret key ever lands in a file, tell the user at once: it must be rotated in the dashboard.
  Deleting it from the file is not enough.

## Running it

`python3 -m http.server 5173 --bind 127.0.0.1` from the project root (or the `projectplanner` entry
in `.claude/launch.json`), then open http://localhost:5173. One server is enough for both agents.
Editing needs a login, which only the user can do.

Run `tests/run.sh` before finishing a change. If it breaks a test you think is wrong, or fixes a known
problem, report it; the tests agent updates `tests/`.
