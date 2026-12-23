# Agent task: a new folder should go to the project root unless a folder is selected

> **Status: done (2026-11-24).** `targetParentId(type)` now sends new folders to the root unless a
> folder is selected, and clicking empty tree space clears the selection. Owner's decision on the
> open question: `+ File` keeps its old behaviour (beside the selected file).

Context for whoever (human or AI agent) picks this up. ProjectPlanner is a plain HTML/CSS/JS app
with no build step. See [README.md](README.md) for the layout. The work here is in
[frontend/js/app.js](frontend/js/app.js), and maybe a tooltip in [index.html](index.html).
Don't change [backend/js/store.js](backend/js/store.js) or [backend/js/backend.js](backend/js/backend.js) for this fix.

Run locally with `python3 -m http.server 5173` and open http://localhost:5173 (you must be
logged in to edit; see [SETUP.md](SETUP.md)).

## Current behaviour
`+ Folder` (and `+ File`) call `addNew(type)`, which uses `targetParentId()`
([frontend/js/app.js:258](frontend/js/app.js:258)):

- folder selected → new item goes **inside** that folder ✅
- **file** selected → new item goes into **that file's parent folder** ❌ (e.g. selecting
  `src/index.js` and clicking `+ Folder` creates `src/new-folder`)
- nothing selected → project root ✅

There is also no way to get back to "nothing selected": clicking empty space in the tree
does nothing, so once anything is selected the root can't be targeted.

## Expected behaviour
- `+ Folder` adds the new folder **inside the selected folder** if a folder is selected,
  otherwise at the **project root**. Selecting a file no longer counts as "inside its folder".
- `+ File`: keep the current behaviour (beside the selected file) unless the owner decides
  otherwise. **Open question for the owner:** should `+ File` follow the same rule as `+ Folder`?
- Clicking empty space in the tree (below the last row) **clears the selection**, so the
  next `+ Folder` / `+ File` goes to the root. The details panel then shows "Nothing selected".

## Pointers
- `targetParentId()` [frontend/js/app.js:258](frontend/js/app.js:258). Make it take the item type, or add a
  separate `folderTargetId()` for folders. It's also used by `Paste paths…`
  ([frontend/js/app.js:877](frontend/js/app.js:877)); keep that working sensibly.
- `addNew()` [frontend/js/app.js:282](frontend/js/app.js:282); toolbar buttons wired at
  [frontend/js/app.js:874](frontend/js/app.js:874)–[875](frontend/js/app.js:875).
- Tree click handler: [frontend/js/app.js:911](frontend/js/app.js:911). When the click isn't on a `.row`,
  set `ui.selectedId = null` and re-render the tree and details.
- Update the toolbar button tooltips in [index.html](index.html) if the rule changes.

## Done when
- [ ] Select a file inside `src/`, click `+ Folder` → folder appears at the project root.
- [ ] Select a folder, click `+ Folder` → folder appears inside it (unchanged).
- [ ] Click empty tree space → selection clears; `+ Folder` → root.
- [ ] `Paste paths…` still adds into the selected folder, or the root.
- [ ] Read-only share-link view is unaffected (no add buttons there).

## General
- Keep the existing code style (`el()` helper, no frameworks, no new dependencies).
- Test in the browser while logged in, and check the console has no errors.
- Update [README.md](README.md) if the behaviour description changes.
- Line numbers were accurate when this was written; if [agent-bug-2-inline-rename.md](agent-bug-2-inline-rename.md)
  was done first, search for the function names instead.
