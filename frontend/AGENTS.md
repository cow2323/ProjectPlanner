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

## Logging in with Google

The login dialog shows Google's own button (`showGoogleButton`, `js/app.js`), so people don't see
Supabase's address and the page doesn't reload. Its script loads only when the dialog opens. If it can't,
our own button appears and uses `Backend.signIn('google')`, which does show that address. Google's button
works only on addresses listed in Google Cloud (see step 5 in `SETUP.md`).

## Conventions

- Plain scripts, one global per file. No modules, framework or build step.
- Read and change data only through `Store`; use `Backend` only for the members in the contract.
- Put user text on the page as text nodes. Notepad HTML must go through `Notepad.cleanHtml`: visitors
  can write to shared sections, so treat it as untrusted.
- Views to check: setup, signed out, owner, shared link, bad link, load error; light and dark mode; 320,
  375, 768 and 1300 px wide, with no sideways scrolling.
- Rules for narrow windows and touch screens stay at the end of `styles.css`, so that they win. Don't put
  anything people need only in a tooltip or on hover.
- Open popup menus with `placeMenu` (`js/app.js`), which keeps them inside the window.

## Known problems (2026-12-24)

Remove entries as they are fixed, and ask the tests agent for a test that keeps each one fixed. Found
by an agent running the app in headless Chrome with fake data; "by reading" marks what was not run.
Numbers are kept when entries are removed.

### Notepad

9. **Undo doesn't work after Enter or a paste of several lines.** Redrawing (`draw`, `js/notepad.js`)
   clears the browser's undo history, and the shortcut handler in `js/app.js` ignores app undo in text.
10. **Pasting several lines scrambles text.** Text after the cursor stays on the first line, and only the
    first `- ` becomes a bullet.
12. **Enter while composing Japanese, Chinese or Korean** splits the line, and also ends a rename in the
    tree early. Tested with a simulated event. Fix: ignore keys while `e.isComposing`.
14. **Lines over 4,000 characters are cut when saved,** with no message.
15. **A line id containing quotes breaks Backspace and arrow keys on that line,** because ids go into
    `querySelector` unescaped (`js/notepad.js`). It takes a hand-made request. Fix: `CSS.escape`.
16. **The to-do button with no cursor in the notepad** adds an empty to-do on every click.
17. **A "View only" badge's tooltip says people can edit** (`sectionEl` and the `SHARE` hints,
    `js/notepad.js`).

### Everything else

18. **Typing is slow in large projects:** about 0.2 s per key with 2,000 items, because `renderAll`
    (`js/app.js`) rebuilds the whole tree each time.
19. **Keyboard and screen readers:** focus is lost after using a progress chip, choosing an icon, ticking
    a to-do or pressing Escape in the sharing menu, and arrow keys do nothing in that menu. The tree has
    no label or `aria-activedescendant`, and the live summary is replaced on every keystroke.
20. **A network failure on a share link says the link doesn't work** (`openShared`, `js/app.js`), with no
    way to retry.
21. **Adding a file while searching** hides it if its name doesn't match the search.
22. **Signing out leaves traces:** search text stays in the box, hidden elements keep the project and
    account names until reload, and an open share dialog stays open if sign-out happens in another tab.
23. **Low contrast:** primary buttons in dark mode (2.85:1) and the "In progress" badge in light mode
    (2.32:1). The usual minimum is 4.5:1.
