# ProjectPlanner tests

Read [the root AGENTS.md](../AGENTS.md) first. The tests agent owns this folder. It can read and run
`frontend/` and `backend/`, but not change them.

```bash
tests/run.sh
```

Add `backend`, `frontend`, or a file such as `frontend/notepad` to run part of it. There is nothing to
install, but it uses programs already on this Mac: Node 22 or newer, Google Chrome (frontend) and
Postgres (database rules). Without Chrome or Postgres, those tests are skipped, so check the
`skipped` count.

| File | Covers |
|---|---|
| `backend/store.test.js` | Projects, items, undo, saving, notepad merging, import/export |
| `backend/saving.test.js` | Failed saves: retries, lost replies, rejected values, account changes |
| `backend/merging.test.js` | Notepad edits made at the same time: private lines stay private, undo is exact |
| `backend/restoring.test.js` | Restoring deleted projects, and edits to things deleted elsewhere |
| `backend/backend.test.js` | Login info, loading, conflicts, errors |
| `backend/database.test.js` | The real `schema.sql` and migrations: who can see and change what |
| `backend/shared-names.test.js` | Share-link functions: names shown, lines refused, migrations equal to `schema.sql` |
| `backend/keys.test.js` | The Supabase key rules in the root `AGENTS.md` |
| `backend/known-problems.test.js` | Fixed problems from `backend/AGENTS.md` |
| `frontend/owner.test.js` | Logged-out screens and everyday use when logged in |
| `frontend/notepad.test.js` | Notepad editor and the share-link view |
| `frontend/editing-together.test.js` | Cursor and text while others edit; private lines from another tab |
| `frontend/visitor-saves.test.js` | Failed and refused visitor saves; emails never shown as names |
| `frontend/safeguards.test.js` | Account changes, moving old projects, sign-out, private headings, link on/off |
| `frontend/known-problems.test.js` | Fixed problems from `frontend/AGENTS.md` |

## How it works

- **Nothing touches the live Supabase project.** `helpers/fake-supabase.js` replaces the library, and
  Chrome runs without internet access. The fake has almost no security rules; `database.test.js` checks
  those on a temporary local Postgres that is deleted afterwards.
- **Keep the fake honest:** `shared-names.test.js` compares its share-link functions with the real ones.
  If those change in `schema.sql`, change the fake too. It can fail a request, refuse it, lose or hold
  back the reply; see the top of the file.
- **What that leaves out:** real Google/GitHub login, the real Supabase library, and whether the live
  database matches `schema.sql`.
- **Read-only:** on macOS, `run.sh` blocks test runs from writing to the project outside `tests/`. The
  agent's other tools are limited by `.claude/hooks/tests-agent-guard.mjs`.
- **No fixed waits.** Data layer tests run timers 50 times faster; wait with `eventually()`. In browser
  tests `page.until()` waits for something and `page.skip(ms)` lets time pass, both by jumping the page's
  clock ahead (`helpers/clock.js`). `page.waitFor()` waits in real time.
- `helpers/editor.js` has shortcuts for notepad tests in which someone else edits too.
- One Chrome per file is enough: call `browserSuite()` once, at the top.
- **Checking that a test catches a bug:** `PP_ROOT=/path/to/old/copy tests/run.sh` runs the suite on
  another copy of the project.

## Known problems

A test marked `known('...')` asserts the correct behaviour for a bug that isn't fixed yet. It shows as
a failure and counts as `todo`, but doesn't fail the run. When one passes, the bug is fixed: remove
the `known(...)` marker so it guards against the bug coming back.
