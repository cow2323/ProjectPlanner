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
| `backend/backend.test.js` | Login info, loading, conflicts, errors |
| `backend/database.test.js` | The real `schema.sql` and migrations: who can see and change what |
| `backend/keys.test.js` | The Supabase key rules in the root `AGENTS.md` |
| `backend/known-problems.test.js` | Fixed problems from `backend/AGENTS.md` |
| `frontend/owner.test.js` | Logged-out screens and everyday use when logged in |
| `frontend/notepad.test.js` | Notepad editor and the share-link view |
| `frontend/known-problems.test.js` | Fixed problems from `frontend/AGENTS.md` |

## How it works

- **Nothing touches the live Supabase project.** `helpers/fake-supabase.js` replaces the library, and
  Chrome runs without internet access. The fake has no security rules; `database.test.js` checks those
  on a temporary local Postgres that is deleted afterwards.
- **What that leaves out:** real Google/GitHub login, the real Supabase library, and whether the live
  database matches `schema.sql`.
- **Read-only:** on macOS, `run.sh` blocks test runs from writing to the project outside `tests/`. The
  agent's other tools are limited by `.claude/hooks/tests-agent-guard.mjs`.
- Data layer tests run timers 50 times faster. Use `eventually()` or `page.waitFor()`, not fixed waits.

## Known problems

A test marked `known('...')` asserts the correct behaviour for a bug that isn't fixed yet. It shows as
a failure and counts as `todo`, but doesn't fail the run. When one passes, the bug is fixed: remove
the `known(...)` marker so it guards against the bug coming back.
