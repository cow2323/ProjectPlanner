# ProjectPlanner frontend

Read [the root AGENTS.md](../AGENTS.md) first: it has the ownership rules and the `Backend`/`Store`
contract. You own this folder and [`index.html`](../index.html). Don't edit `backend/`.

| File | Role |
|---|---|
| [`index.html`](../index.html) | Page structure, dialogs, script order. Stays at the project root so the site's address, login redirects and share links don't change. |
| [`js/app.js`](js/app.js) | Rendering, login flow, share links, visitor saves, notepad polling, events |
| [`js/notepad.js`](js/notepad.js) | Notepad editor, section sharing menus, shared-section view |
| [`js/icons.js`](js/icons.js) | File types, icons and which extensions pick them |
| [`css/styles.css`](css/styles.css) | Styling, light and dark mode |

## Conventions

- Plain scripts, one global per file. No modules, framework or build step.
- Read and change data only through `Store`; use `Backend` only for the members in the contract.
- Put user text on the page as text nodes. Notepad HTML must go through `Notepad.cleanHtml`: visitors
  can write to shared sections, so treat it as untrusted.
- Views to check: setup, signed out, owner, shared link, bad link, load error; light and dark mode.

## Known problems (2026-12-23)

Remove entries as they are fixed.

1. **The share dialog is misleading.** It says visitors can't make changes (`renderShareDialog` in
   `js/app.js`), but newly shared notepad sections default to "can edit" (`setHeading` in
   `js/notepad.js`).
2. **The Supabase library is not pinned.** `index.html` loads `@supabase/supabase-js@2` from a public
   CDN with no exact version or integrity check, so a compromised copy could read session tokens.
