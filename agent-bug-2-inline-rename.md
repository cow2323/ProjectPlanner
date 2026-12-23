# Agent task: double-clicking a file renames it right in the file tree

> **Status: done (2026-11-24).** See `startRename` / `finishRename` / `renameInput` in
> [frontend/js/app.js](frontend/js/app.js). F2 also starts a rename (files and folders).
> **Follow-up (owner request):** double-click now renames folders too, instead of opening/closing
> them. Folders open/close with the arrow, ← →, or double-click in the read-only share view.

Context for whoever (human or AI agent) picks this up. ProjectPlanner is a plain HTML/CSS/JS app
with no build step. See [README.md](README.md) for the layout. The work here is in
[frontend/js/app.js](frontend/js/app.js), plus a little CSS in [frontend/css/styles.css](frontend/css/styles.css).
Don't change [backend/js/store.js](backend/js/store.js) or [backend/js/backend.js](backend/js/backend.js) for this fix.

Run locally with `python3 -m http.server 5173` and open http://localhost:5173 (you must be
logged in to edit; see [SETUP.md](SETUP.md)).

## Current behaviour
Double-clicking a file row focuses the **Name** box in the details panel on the right
([frontend/js/app.js:918](frontend/js/app.js:918)–[923](frontend/js/app.js:923)). Double-clicking a folder
expands/collapses it.

## Expected behaviour
Double-clicking a **file** turns its name in the tree row into a text box, in place:

- The box is pre-filled with the current name and the text is selected, ready to type over.
- **Enter** or clicking elsewhere (blur) → saves the new name.
- **Escape** → cancels and restores the old name.
- An empty or whitespace-only name → cancel (keep the old name).
- Only one row can be in rename mode at a time.
- Not available in read-only share-link mode (`editable()` is false).
- Folder double-click keeps toggling open/closed. Optional nice-to-have: **F2** on the
  selected row (file *or* folder) starts the same inline rename.

## Pitfalls (please read)
1. **Re-rendering destroys the input.** `Store.updateItem()` triggers `Store.onChange` →
   `renderTree()` ([frontend/js/app.js:639](frontend/js/app.js:639)), which rebuilds every row. So:
   - Don't save on every keystroke. Call `Store.updateItem(id, { name })` once, on commit.
   - Track the row being renamed (e.g. `ui.renamingId`) and have `renderTree()`
     ([frontend/js/app.js:400](frontend/js/app.js:400)) render an `<input>` instead of the `.row-name` span
     ([frontend/js/app.js:424](frontend/js/app.js:424)) for that id, so a re-render triggered by something else
     (like a background save error) doesn't drop it. Focus it after render.
2. **The tree's keyboard shortcuts will fire while typing.** The `#tree` keydown handler
   ([frontend/js/app.js:926](frontend/js/app.js:926)) treats **Backspace/Delete as "delete this item"**,
   and arrows/Enter as navigation. Return early when `e.target` is the rename input (or any
   `input`), otherwise pressing Backspace in the box will try to delete the file.
3. **Clicks inside the input** bubble to the tree click handler
   ([frontend/js/app.js:911](frontend/js/app.js:911)) and re-select/re-render. Ignore clicks whose target is
   the rename input.
4. After committing, the details panel's Name box must show the new name. Call `renderDetails()`
   if that file is selected.
5. Escape also closes open dropdown menus via a document listener. Make sure Escape in
   the rename box doesn't trigger anything else.

## Styling
Make the input fit the row: same font size, no extra height, so the row doesn't jump. Something
like `.row-rename { font: inherit; padding: 1px 4px; height: 22px; width: 100%; }` in
[frontend/css/styles.css](frontend/css/styles.css).

## Done when
- [ ] Double-click a file → its name becomes an editable box with the text selected.
- [ ] Type a new name + Enter → row and details panel show it; reload → name persisted (Supabase).
- [ ] Escape → old name back, nothing saved.
- [ ] Blank name + Enter → old name kept.
- [ ] Backspace / arrow keys while renaming only edit the text: no delete dialog, no selection change.
- [ ] Double-click a folder → still expands/collapses.
- [ ] Share-link (read-only) view: double-click does not start a rename.

## General
- Keep the existing code style (`el()` helper, no frameworks, no new dependencies).
- Test in the browser while logged in, and check the console has no errors.
- Update [README.md](README.md)'s keyboard section (mention double-click / F2 to rename).
- Line numbers were accurate when this was written; if [agent-bug-1-new-folder-root.md](agent-bug-1-new-folder-root.md)
  was done first, search for the function names instead.
