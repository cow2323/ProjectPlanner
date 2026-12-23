# ProjectPlanner

A to-do list for project management, organised as a file tree. Each file and folder is its own
item: you don't open the files themselves, you describe them and track how close they are to done. 
THis project is perfect for teams and project management where collaberation over time and organisation can be a challenge. 
Use cases include but not limited to:
- Large scale Saas Solutions
- Large scale code projects
- Journal editing
- Longer writing projects
- Music Rehearsals / Sheet music
- Mixing Project with many files

## What you can do

- **Accounts**: anyone can open the app. Creating a project asks you to log in with Google or
  GitHub, and your projects are saved to your account so you can reach them from any device.
- **Share links**: from project settings (the gear next to the project name) you can create a
  link that anyone can open to view the project without an account. Visitors can't change anything
  except notepad sections you share as "can edit". Turning sharing off makes the old link stop working.
- **Projects**: create and switch between several projects. Rename, share and delete live in
  project settings.
- **Files & folders**: add them one at a time (`+ File`, `+ Folder`) or paste a list of paths
  (`Paste paths…`, e.g. `src/components/Button.js`); missing folders are created for you.
- **File icons**: each file gets an icon from its extension (text, code, sheet music, audio,
  audio project, MIDI, movie, movie edit, script, subtitles, image, design, document, spreadsheet,
  presentation, 3D, font, config, archive). PDFs count as text. Override it in the details panel's
  icon picker; "Auto" goes back to the extension. The list lives in `frontend/js/icons.js`.
- **Notepad**: when nothing is selected, the right panel is the project's notepad, one page with a
  formatting toolbar (**B**, *I*, Heading, • List, ☐ To-do) and shortcuts (`# ` heading, `- ` list,
  `[] ` to-do). Each **heading starts a section** with its own sharing, set from the badge on the heading:
  🔒 *Private* (default), 🌐 *Share with anyone* (via the share link, no login; editors type their name) or
  🔗 *People with link* (via the share link; anyone can read it, but editing needs a login), each with **Can view** or **Can edit** (default).
  Text above the first heading is always private. Visitors see only shared sections; ticks and edits show
  who made them, and simultaneous edits are merged line by line, never overwritten. The database itself
  enforces the rules (see `save_shared_section` in `backend/supabase/schema.sql`).
- **Describe each item**: *What is it?* and *What does it do?*
- **Track progress**: 0–100% per file, with quick buttons and a Not started / In progress / Done status.
  A folder's progress is the average of every file inside it; the project total sits in the summary bar.
- **Organise**: move items between folders, search by name or description, hide finished items.
- **Back up**: Export a project to JSON and Import it again (imports always add a new project).

Double-click a file or folder (or press F2) to rename it right in the tree; open and close
folders with the arrow next to them. New folders go inside the
selected folder, otherwise at the project root; click empty space in the tree to clear the selection.

**Undo / redo**: the arrow buttons above the tree, or ⌘Z / ⌘⇧Z (Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y on
Windows). Covers adding, renaming, editing, progress, moving, deleting, pasting paths and project
create/rename/delete/import. Typing bursts count as one step. Inside a text box, ⌘Z undoes the text as
usual. Turning a share link on/off isn't undoable. History lasts until you reload or log out.

Keyboard (tree focused): ↑ ↓ move, ← → collapse/expand, F2 renames, Enter jumps to the details
panel, Delete removes the item.

## Running it

First connect Supabase. **[SETUP.md](SETUP.md)** walks through it (about 15 minutes, free tier).
There's no build step. Serve the folder with any static server:

```bash
python3 -m http.server 5173 --bind 127.0.0.1
```

then open http://localhost:5173.

## Code layout

- `index.html`: page structure and dialogs
- `frontend/css/styles.css`: styling (light and dark mode)
- `backend/js/config.js`: Supabase URL and public key
- `backend/js/backend.js`: the only code that talks to Supabase (login, loading, saving)
- `frontend/js/icons.js`: file types, their icons, and which extensions pick them
- `frontend/js/notepad.js`: the notepad editor, section sharing menus and the share-link view of shared sections
- `backend/js/store.js`: in-memory data, progress roll-up, import/export; saves changes in the background
- `frontend/js/app.js`: rendering, login flow, share links, event handling
- `backend/supabase/schema.sql`: database tables and security rules (run once in Supabase)
- `tests/`: automated tests; run them with `tests/run.sh` (see [tests/AGENTS.md](tests/AGENTS.md))
- `AGENTS.md`: how the agents split the work, and the interface between frontend and backend
