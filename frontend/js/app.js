/* UI layer. Reads from and writes to Store; talks to Backend only for login and loading. */
(() => {
  const $ = (sel) => {
    // Finds the first element matching a selector.
    return document.querySelector(sel);
  };

  /* ---------- app state ---------- */

  const UI_KEY = 'projectplanner.ui.v1';
  const AFTER_LOGIN_KEY = 'projectplanner.afterLogin';
  const LEGACY_DISMISSED_KEY = 'projectplanner.legacyDismissed';
  const shareToken = new URLSearchParams(location.search).get('share');

  /**
   * mode:
   *   loading    – waiting for login state / data
   *   setup      – Supabase keys missing (developer needs to finish SETUP.md)
   *   signedOut  – blank "create a project" screen; creating asks you to log in
   *   owner      – signed in, editing your own projects
   *   loadError  – signed in but projects failed to load
   *   shared     – viewing someone's project through a share link (read-only)
   *   badShare   – share link is invalid or was turned off
   */
  let mode = 'loading';

  const ui = {
    user: null,
    selectedId: null,
    renamingId: null,   // item whose name is being edited inline in the tree
    renameDraft: '',    // what's typed so far (survives tree re-renders)
    collapsed: new Set(),
    search: '',
    hideDone: false,
    activeProjectId: null,
  };

  try {
    const saved = JSON.parse(localStorage.getItem(UI_KEY) || '{}');
    ui.collapsed = new Set(saved.collapsed || []);
    ui.hideDone = !!saved.hideDone;
    ui.activeProjectId = saved.activeProjectId || null;
  } catch (_) { /* ignore */ }

  const saveUi = () => {
    // Remembers collapsed folders, the hide-done choice and the active project in this browser.
    localStorage.setItem(UI_KEY, JSON.stringify({
      collapsed: [...ui.collapsed], hideDone: ui.hideDone, activeProjectId: ui.activeProjectId,
    }));
  };

  const editable = () => {
    // Tells whether the user can change what is on screen.
    return mode === 'owner';
  };
  const project = () => {
    // Returns the project being shown, or null.
    return Store.activeProject();
  };

  /* ---------- helpers ---------- */

  const el = (tag, attrs = {}, ...kids) => {
    // Builds an element. Attributes starting with "on" become event handlers; children can be text or nodes.
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style') node.style.cssText = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k in node && typeof v !== 'string') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return node;
  };

  const ICONS = {
    file: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.5h5L12.5 5v9.5h-8.5z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M9 1.5V5h3.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
    dir: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    caret: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  const icon = (name, cls = '') => {
    // Builds an icon element from the built-in set.
    const span = el('span', { class: `icon ${cls}` });
    span.innerHTML = ICONS[name];
    return span;
  };

  const itemIcon = (it) => {
    // Folder icon, or the file's type icon (hand-picked, else from its extension).
    if (it.type === 'dir') return icon('dir', 'icon-dir');
    const span = el('span', { class: 'icon icon-file', title: FileTypes.label(FileTypes.of(it)) });
    span.innerHTML = FileTypes.svg(FileTypes.of(it));
    return span;
  };

  const status = (p) => {
    // Turns a percentage into its status label and colour class.
    if (p >= 100) return { label: 'Done', cls: 's-done' };
    if (p <= 0) return { label: 'Not started', cls: 's-none' };
    return { label: 'In progress', cls: 's-mid' };
  };

  const meter = (p, cls = '') => {
    // Builds a progress bar.
    return el('span', { class: `meter ${status(p).cls} ${cls}`, role: 'img', 'aria-label': `${p}% complete` },
      el('span', { class: 'meter-fill', style: `width:${p}%` }));
  };

  const timeAgo = (ts) => {
    // Describes how long ago a timestamp was, or gives the date after a day.
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} hr ago`;
    return new Date(ts).toLocaleDateString();
  };

  let toastTimer;
  const toast = (msg, ms = 2600) => {
    // Shows a short message at the bottom of the page for "ms" milliseconds.
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), ms);
  };

  const waitForClose = (dlg) => {
    // Waits for a dialog to close and resolves with how it was closed.
    return new Promise((resolve) => {
      dlg.addEventListener('close', function done() {
        dlg.removeEventListener('close', done);
        resolve(dlg.returnValue);
      });
    });
  };

  const askText = async (title, value = '') => {
    // Asks for one line of text. Resolves with null if cancelled.
    const dlg = $('#textDialog');
    const input = $('#textDialogInput');
    $('#textDialogTitle').textContent = title;
    input.value = value;
    dlg.returnValue = '';
    dlg.showModal();
    input.select();
    return (await waitForClose(dlg)) === 'ok' ? input.value.trim() : null;
  };

  const askConfirm = async (title, message, okLabel = 'Delete') => {
    // In-app replacement for window.confirm(), which some browsers/embeds block.
    const dlg = $('#confirmDialog');
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    $('#confirmOk').textContent = okLabel;
    dlg.returnValue = '';
    dlg.showModal();
    $('#confirmOk').focus();
    return (await waitForClose(dlg)) === 'ok';
  };

  document.addEventListener('click', (e) => {
    const closer = e.target.closest('dialog [data-close]');
    if (closer) closer.closest('dialog').close('cancel');
  });

  /* ---------- dropdown menus (project settings, account) ---------- */

  let openMenuState = null; // { btn, menu }

  const openMenu = (btn, menu, { alignRight = false } = {}) => {
    // Opens a dropdown menu under its button, closing any other.
    closeMenu();
    menu.hidden = false;
    const r = btn.getBoundingClientRect();
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.left = `${alignRight ? Math.max(8, r.right - menu.offsetWidth) : r.left}px`;
    btn.setAttribute('aria-expanded', 'true');
    openMenuState = { btn, menu };
    menu.querySelector('.menu-item')?.focus();
  };

  const closeMenu = ({ restoreFocus = false } = {}) => {
    // Closes the open dropdown menu, if there is one.
    if (!openMenuState) return;
    const { btn, menu } = openMenuState;
    openMenuState = null;
    menu.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (restoreFocus && btn.isConnected) btn.focus();
  };

  const isMenuOpen = (menu) => {
    // Tells whether this menu is the open one.
    return openMenuState && openMenuState.menu === menu;
  };

  const toggleMenu = (btn, menu, opts) => {
    // Opens the menu, or closes it if it is already open.
    isMenuOpen(menu) ? closeMenu() : openMenu(btn, menu, opts);
  };

  document.addEventListener('click', (e) => {
    if (openMenuState && !e.target.closest('.menu') && !openMenuState.btn.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (!openMenuState) return;
    const items = [...openMenuState.menu.querySelectorAll('.menu-item')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); closeMenu({ restoreFocus: true }); }
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });
  window.addEventListener('resize', () => closeMenu());

  const gearButton = () => {
    // Builds the project settings button shown next to the project name.
    const btn = el('button', {
      type: 'button', class: 'gear', id: 'settingsBtn', title: 'Project settings',
      'aria-label': 'Project settings', 'aria-haspopup': 'menu',
      'aria-expanded': String(!!isMenuOpen($('#settingsMenu'))),
      onclick: () => toggleMenu(btn, $('#settingsMenu')),
    });
    btn.innerHTML = ICONS.gear;
    return btn;
  };

  /* ---------- login ---------- */

  const requireLogin = (afterAction, title = 'Log in to create a project') => {
    // Returns true if signed in; otherwise opens the login dialog and remembers what to do after.
    if (ui.user) return true;
    if (!Backend.configured) {
      toast('Login isn’t set up yet. See SETUP.md.');
      return false;
    }
    $('#loginTitle').textContent = title;
    $('#loginError').hidden = true;
    $('#loginDialog').dataset.after = afterAction || '';
    $('#loginDialog').showModal();
    return false;
  };

  document.querySelectorAll('#loginDialog [data-provider]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      const dlg = $('#loginDialog');
      if (dlg.dataset.after) sessionStorage.setItem(AFTER_LOGIN_KEY, dlg.dataset.after);
      try {
        await Backend.signIn(btn.dataset.provider); // navigates away to Google/GitHub
      } catch (err) {
        sessionStorage.removeItem(AFTER_LOGIN_KEY);
        const err$ = $('#loginError');
        err$.textContent = `Couldn’t start login: ${err.message}`;
        err$.hidden = false;
      }
    }));

  const runAfterLogin = () => {
    // Carries on with what the user was doing before login sent them away.
    const action = sessionStorage.getItem(AFTER_LOGIN_KEY);
    sessionStorage.removeItem(AFTER_LOGIN_KEY);
    if (action === 'new-project') newProject();
    if (action === 'import') toast('You’re logged in. Choose Import to pick your file.', 4000);
  };

  const renderAccount = () => {
    // Shows the login button or the account button and menu details.
    const btn = $('#accountBtn');
    const showLogin = !ui.user && Backend.configured && mode !== 'loading';
    $('#loginBtn').hidden = !showLogin;
    btn.hidden = !ui.user;
    if (!ui.user) return;
    const u = ui.user;
    btn.replaceChildren(u.avatar
      ? el('img', { src: u.avatar, alt: '', referrerpolicy: 'no-referrer' })
      : el('span', { class: 'initial' }, (u.name || '?').trim().charAt(0).toUpperCase()));
    btn.title = u.email || u.name;
    btn.setAttribute('aria-label', `Account: ${u.name}`);
    $('#accountName').textContent = u.name;
    $('#accountEmail').textContent = u.email && u.email !== u.name ? u.email : '';
  };

  /* ---------- selection / targets ---------- */

  const targetParentId = (type = 'file') => {
    // Where a new item goes.
    // - A folder is selected → inside it.
    // - A file is selected → new files go beside it; new folders go to the project root.
    // - Nothing selected → project root.
    const sel = Store.item(ui.selectedId);
    if (!sel) return null;
    if (sel.type === 'dir') return sel.id;
    return type === 'dir' ? null : sel.parentId;
  };

  const select = (id, { focusTree = false } = {}) => {
    // Selects an item and scrolls it into view.
    // Skip the re-render when re-clicking the same row, so double-click lands on a stable element.
    if (id !== ui.selectedId) {
      ui.selectedId = id;
      renderTree();
      renderDetails();
    }
    if (focusTree) $('#tree').focus();
    const row = document.querySelector(`.row[data-id="${id}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  };

  const expandAncestors = (id) => {
    // Opens every folder an item is inside, so it can be seen.
    let cur = Store.item(id);
    while (cur && cur.parentId) {
      ui.collapsed.delete(cur.parentId);
      cur = Store.item(cur.parentId);
    }
    saveUi();
  };

  const addNew = (type, parentId = targetParentId(type)) => {
    // Adds a file or folder, selects it and puts the cursor in its name box.
    const p = project();
    if (!p || !editable()) return;
    const it = Store.addItem({ projectId: p.id, parentId, type });
    if (parentId) ui.collapsed.delete(parentId);
    expandAncestors(it.id);
    select(it.id);
    const name = $('#nameInput');
    if (name) {
      name.focus();
      name.select();
    }
  };

  /* ---------- rendering ---------- */

  const renderWelcome = () => {
    // Fills the welcome card for the current mode: setup, bad link, load error, signed out or no projects.
    const title = $('#welcomeTitle');
    const text = $('#welcomeText');
    const actions = $('#welcomeActions');
    const intro = 'Add the files and folders your project needs, describe what each one is and does, '
      + 'and track how close each is to done. Folder and project progress add up automatically.';
    const createBtns = () => {
      // Builds the create and import buttons.
      return [
        el('button', { type: 'button', class: 'btn primary', 'data-action': 'new-project' }, 'Create a new project'),
        el('button', { type: 'button', class: 'btn ghost', 'data-action': 'import' }, 'Import a project'),
      ];
    };

    if (mode === 'setup') {
      title.textContent = 'Almost ready: connect Supabase';
      text.textContent = Backend.problem === 'library-not-loaded'
        ? 'The Supabase library couldn’t be loaded. Check your internet connection and reload.'
        : 'Add your Supabase project URL and publishable key to backend/js/config.js. SETUP.md walks through it step by step.';
      actions.replaceChildren();
    } else if (mode === 'badShare') {
      title.textContent = 'This link doesn’t work';
      text.textContent = 'The project may have been deleted, or its owner turned off sharing.';
      actions.replaceChildren(el('a', { class: 'btn primary', href: './' }, 'Go to ProjectPlanner'));
    } else if (mode === 'loadError') {
      title.textContent = 'Couldn’t load your projects';
      text.textContent = 'Check your connection and try again.';
      actions.replaceChildren(el('button', { type: 'button', class: 'btn primary', onclick: loadAccount }, 'Try again'));
    } else if (mode === 'signedOut') {
      const legacy = Store.readLegacyLocal().length;
      title.textContent = 'Plan your project file by file';
      text.textContent = legacy
        ? `${intro} You have ${legacy} project${legacy === 1 ? '' : 's'} saved in this browser from before. Log in to move ${legacy === 1 ? 'it' : 'them'} to your account.`
        : intro;
      actions.replaceChildren(...createBtns());
    } else {
      title.textContent = 'Create your first project';
      text.textContent = intro;
      actions.replaceChildren(...createBtns());
    }
  };

  const renderShell = () => {
    // Shows or hides the main parts of the page for the current mode and refreshes the top bar.
    const list = Store.projects();
    const showWorkspace = (mode === 'owner' || mode === 'shared') && list.length > 0;
    const showWelcome = !showWorkspace && mode !== 'loading';

    document.body.classList.toggle('read-only', mode === 'shared');
    $('#loading').hidden = mode !== 'loading';
    $('#welcome').hidden = !showWelcome;
    $('#workspace').hidden = !showWorkspace;
    $('#sharedBanner').hidden = mode !== 'shared';
    if (mode === 'shared') {
      const editable = (project()?.sharedNotepad || []).some((b) => b.type === 'h' && b.access === 'edit');
      $('#sharedBannerText').textContent = editable
        ? 'You’re viewing a shared project. Some shared notes can be edited; everything else is read-only.'
        : 'You’re viewing a shared project. It’s read-only.';
    }
    $('#projectControls').style.visibility = showWorkspace ? 'visible' : 'hidden';
    $('#newProjectBtn').hidden = !(mode === 'owner' || mode === 'signedOut');
    if (showWelcome) renderWelcome();

    const active = project();
    $('#projectSelect').replaceChildren(...list.map((p) =>
      el('option', { value: p.id, selected: active && p.id === active.id }, p.name)));
    renderAccount();
    renderHistory();
  };

  const renderSummary = () => {
    // Draws the project name, overall progress and file counts.
    const p = project();
    if (!p) return;
    const s = Store.projectStats(p.id);
    $('#summary').replaceChildren(
      el('div', { class: 'summary-main' },
        el('div', { class: 'summary-name' },
          el('h2', { class: 'summary-title', title: p.name }, p.name),
          editable() ? gearButton() : null,
          editable() && p.shareToken ? el('span', { class: 'shared-pill', title: 'Anyone with the link can view. Notepad sections marked “can edit” can be edited; some need a login' }, 'Shared') : null),
        el('div', { class: 'summary-progress' },
          meter(s.progress, 'meter-lg'),
          el('strong', { class: 'summary-pct' }, `${s.progress}%`))),
      el('ul', { class: 'summary-stats' },
        el('li', {}, el('b', {}, s.files), ' files'),
        el('li', {}, el('b', {}, s.dirs), ' folders'),
        el('li', { class: 's-done' }, el('i'), el('b', {}, s.done), ' done'),
        el('li', { class: 's-mid' }, el('i'), el('b', {}, s.inProgress), ' in progress'),
        el('li', { class: 's-none' }, el('i'), el('b', {}, s.notStarted), ' not started')));
  };

  const matchesSearch = (it) => {
    // Tells whether the search text is in an item's name or descriptions.
    const q = ui.search.toLowerCase();
    return it.name.toLowerCase().includes(q)
      || it.description.toLowerCase().includes(q)
      || it.purpose.toLowerCase().includes(q);
  };

  const visibleChildren = (projectId, parentId) => {
    // Returns the subtree rows to show under parentId, honouring search + hide-done.
    const out = [];
    for (const it of Store.children(projectId, parentId)) {
      const kids = it.type === 'dir' ? visibleChildren(projectId, it.id) : [];
      const pct = Store.progressOf(it.id);
      const doneHidden = ui.hideDone && pct >= 100 && (it.type === 'file' || Store.isComputed(it.id));
      const selfMatch = !ui.search || matchesSearch(it);
      if (doneHidden && !kids.length) continue;
      if (!selfMatch && !kids.length) continue;
      out.push({ it, kids, pct, dim: ui.search && !selfMatch });
    }
    return out;
  };

  const renderTree = () => {
    // Redraws the file tree, keeping an open rename box and its cursor.
    const p = project();
    const tree = $('#tree');
    if (!p) return tree.replaceChildren();

    const rows = [];
    const filtering = !!ui.search;
    const walk = (nodes, depth) => {
      // Adds a row for each item, then for what is inside the open folders.
      for (const { it, kids, pct, dim } of nodes) {
        const isDir = it.type === 'dir';
        const open = isDir && (filtering || !ui.collapsed.has(it.id));
        const st = status(pct);
        rows.push(el('div', {
          class: `row ${it.id === ui.selectedId ? 'selected' : ''} ${dim ? 'dim' : ''}`,
          role: 'treeitem',
          'data-id': it.id,
          'aria-selected': String(it.id === ui.selectedId),
          'aria-expanded': isDir ? String(open) : null,
          style: `--depth:${depth}`,
        },
          isDir
            ? el('button', { type: 'button', class: `caret ${open ? 'open' : ''}`, tabindex: '-1', 'aria-label': open ? 'Collapse' : 'Expand', 'data-toggle': it.id }, icon('caret'))
            : el('span', { class: 'caret-spacer' }),
          itemIcon(it),
          it.id === ui.renamingId
            ? renameInput(it)
            : el('span', { class: 'row-name' }, it.name),
          el('span', { class: 'row-desc' }, it.description),
          meter(pct),
          el('span', { class: `row-pct ${st.cls}` }, `${pct}%`)));
        if (open) walk(kids, depth + 1);
      }
    };
    walk(visibleChildren(p.id, null), 0);

    // Re-rendering removes the focused rename box; don't let that count as "clicked away".
    const renaming = tree.querySelector('.row-rename');
    const selection = renaming && [renaming.selectionStart, renaming.selectionEnd];
    treeRendering = true;
    try {
      renderTreeRows(tree, rows, p);
    } finally {
      treeRendering = false;
    }
    const box = tree.querySelector('.row-rename');
    if (box) {
      box.focus();
      if (selection) box.setSelectionRange(...selection);
      else box.select();
    }
  };

  let treeRendering = false;

  const renderTreeRows = (tree, rows, p) => {
    // Puts the rows in the tree, or a message when there are none.
    if (!rows.length) {
      const hasAny = Store.children(p.id, null).length > 0;
      tree.replaceChildren(el('div', { class: 'tree-empty' },
        hasAny
          ? 'Nothing matches the current filter.'
          : editable()
            ? el('div', {},
                el('p', {}, 'No files or folders yet.'),
                el('p', { class: 'muted' }, 'Use “+ File”, “+ Folder”, or “Paste paths…” to map out your project.'))
            : el('p', {}, 'This project has no files or folders yet.')));
      return;
    }
    tree.replaceChildren(...rows);
  };

  /* ---------- inline rename in the tree ---------- */

  const renameInput = (it) => {
    // Builds the text box for renaming an item in the tree. Enter saves, Escape cancels, clicking away saves.
    const input = el('input', {
      type: 'text', class: 'row-rename', value: ui.renameDraft, maxlength: '300',
      spellcheck: 'false', autocomplete: 'off', 'aria-label': `Rename ${it.name}`,
      oninput: (e) => (ui.renameDraft = e.target.value),
      onkeydown: (e) => {
        e.stopPropagation(); // keep tree shortcuts (Backspace = delete!) and menu Escape out of it
        if (e.key === 'Enter') { e.preventDefault(); finishRename(true, { focusTree: true }); }
        if (e.key === 'Escape') { e.preventDefault(); finishRename(false, { focusTree: true }); }
      },
      onblur: () => {
        if (treeRendering) return;
        // Wait until focus has landed wherever the user clicked, so re-rendering doesn't fight it.
        const id = it.id;
        setTimeout(() => { if (ui.renamingId === id) finishRename(true); }, 0);
      },
      onclick: (e) => e.stopPropagation(),
      ondblclick: (e) => e.stopPropagation(),
    });
    return input;
  };

  const startRename = (id) => {
    // Turns an item's name in the tree into a text box.
    const it = Store.item(id);
    if (!it || !editable()) return;
    if (ui.renamingId && ui.renamingId !== id) finishRename(true);
    ui.renamingId = id;
    ui.renameDraft = it.name;
    if (ui.selectedId !== id) {
      ui.selectedId = id;
      renderDetails();
    }
    renderTree(); // renders the box, focuses it and selects the text
  };

  const finishRename = (save, { focusTree = false } = {}) => {
    // Closes the rename box, saving the name if "save" is true and it changed.
    const id = ui.renamingId;
    if (!id) return;
    ui.renamingId = null; // clear first: the save below re-renders, which would blur the box again
    const it = Store.item(id);
    const name = ui.renameDraft.trim();
    if (save && it && name && name !== it.name) {
      Store.updateItem(id, { name }); // re-renders the tree via Store.onChange
      // Keep the details panel in sync without rebuilding it (the user may be clicking into it).
      if (ui.selectedId === id) {
        const nameBox = $('#nameInput');
        if (nameBox) nameBox.value = name;
        const pathEl = $('#details .path');
        if (pathEl) pathEl.textContent = pathEl.title = `/${Store.path(id)}`;
      }
    } else {
      renderTree();
    }
    if (focusTree) $('#tree').focus();
  };

  const iconPicker = (it) => {
    // "Icon" field for a file: Automatic, or any of the file types.
    const auto = FileTypes.detect(it.name);
    const choose = (key) => {
      // Saves the chosen icon type; null means automatic.
      if ((it.icon || null) === key) return;
      Store.updateItem(it.id, { icon: key });
      renderDetails();
    };
    const hint = it.icon
      ? `${FileTypes.label(it.icon)}, chosen by you. Automatic would be ${FileTypes.label(auto)}.`
      : `${FileTypes.label(auto)}, picked automatically from the file name.`;
    const typeBtn = (t) => {
      // Builds the button for one icon type.
      const b = el('button', {
        type: 'button', class: `type-btn ${it.icon === t.key ? 'on' : ''}`,
        title: t.label, 'aria-label': t.label, 'aria-pressed': String(it.icon === t.key),
        onclick: () => choose(t.key),
      });
      b.innerHTML = t.svg;
      return b;
    };
    return el('div', { class: 'field icon-picker' },
      el('span', { class: 'field-label' }, 'Icon'),
      el('div', { class: 'type-grid', role: 'group', 'aria-label': 'File icon' },
        el('button', {
          type: 'button', class: `type-btn type-auto ${it.icon ? '' : 'on'}`,
          title: `Automatic (${FileTypes.label(auto)})`, 'aria-pressed': String(!it.icon),
          onclick: () => choose(null),
        }, 'Auto'),
        ...FileTypes.TYPES.map(typeBtn)),
      el('span', { class: 'field-hint' }, hint));
  };

  const field = (label, input, hint) => {
    // Builds a labelled form field with an optional hint.
    return el('label', { class: 'field' },
      el('span', { class: 'field-label' }, label),
      input,
      hint ? el('span', { class: 'field-hint' }, hint) : null);
  };

  const detailsHead = (it, pct) => {
    // Builds the top of the details panel: icon, type, path and status.
    const isDir = it.type === 'dir';
    const st = status(pct);
    return el('div', { class: 'details-head' },
      itemIcon(it),
      el('div', { class: 'details-head-text' },
        el('span', { class: 'type-label' }, isDir ? 'Folder' : FileTypes.label(FileTypes.of(it))),
        el('code', { class: 'path', title: `/${Store.path(it.id)}` }, `/${Store.path(it.id)}`)),
      el('span', { class: `badge ${st.cls}`, id: 'statusBadge' }, st.label));
  };

  const renderDetails = () => {
    // Draws the details of the selected item, or the notepad when nothing is selected.
    const panel = $('#details');
    const it = Store.item(ui.selectedId);
    const p = project();
    if (!it || !p || it.projectId !== p.id) {
      ui.selectedId = null;
      if (editable() && p) return Notepad.render(panel, p, notepadCtx);
      if (mode === 'shared' && hasSharedSections(p)) return Notepad.renderShared(panel, p, sharedCtx());
      panel.replaceChildren(el('div', { class: 'details-empty' },
        el('h3', {}, 'Nothing selected'),
        el('p', { class: 'muted' }, editable()
          ? 'Pick a file or folder on the left to describe it and update its progress.'
          : 'Pick a file or folder on the left to see what it is and how far along it is.'),
        el('ul', { class: 'tips' },
          el('li', {}, 'Folder progress is the average of every file inside it.'),
          editable() ? el('li', {}, 'New items go inside the selected folder.') : null,
          el('li', {}, 'Use ↑ ↓ to move, ← → to collapse and expand.'))));
      return;
    }
    if (editable()) renderEditableDetails(panel, it, p);
    else renderReadOnlyDetails(panel, it);
  };

  /* ---------- notepad (frontend/js/notepad.js) ---------- */

  const notepadCtx = {
    el, toast, timeAgo,
    userName: () => {
      // Returns the logged-in user's name, or null.
      return ui.user ? ui.user.name : null;
    },
    openShareDialog: () => {
      // Opens the project's share link dialog.
      return openShareDialog();
    },
  };

  /* ---------- shared notepad sections on the share link ---------- */

  const NAME_KEY = 'projectplanner.tickName'; // name typed by visitors who aren't logged in
  const visitorName = () => {
    // Returns the name a visitor typed before, else their account name.
    return localStorage.getItem(NAME_KEY) || (ui.user ? ui.user.name : '');
  };
  const hasSharedSections = (p) => {
    // Tells whether a share-link visitor has any notepad sections to see.
    return !!p && Notepad.sections(p.sharedNotepad || []).some((sec) => sec.head);
  };
  const sectionBlocks = (blocks, headId) => {
    // Returns the lines under one heading.
    return (Notepad.sections(blocks || []).find((sec) => sec.head && sec.head.id === headId) || { blocks: [] }).blocks;
  };

  const sectionSaves = new Map(); // headId -> { timer, blocks }
  const sectionBase = new Map();  // headId -> section lines as last saved/loaded

  const sharedCtx = () => {
    // Builds what the shared notepad view needs: the visitor, their name, and how to log in and save.
    return {
      el, toast, timeAgo,
      user: ui.user,
      name: visitorName(),
      setName: (n) => {
        // Remembers the visitor's name and unlocks the sections that need one.
        localStorage.setItem(NAME_KEY, n); renderDetails();
      },
      login: () => {
        // Asks the visitor to log in so they can edit.
        return requireLogin('', 'Log in to edit shared notes');
      },
      saveSection: (headId, blocks) => {
        // Queues a visitor's edit to one section and saves it once typing pauses.
        const p = project();
        if (!sectionBase.has(headId)) sectionBase.set(headId, sectionBlocks(p.sharedNotepad, headId));
        const q = sectionSaves.get(headId) || {};
        clearTimeout(q.timer);
        q.blocks = blocks;
        q.timer = setTimeout(() => flushSection(headId), 600);
        sectionSaves.set(headId, q);
      },
    };
  };

  const flushSection = async (headId) => {
    // Save a visitor's edits to one section: merge them onto the latest version (so two people
    // editing at once don't overwrite each other) and retry if someone saved in between.
    const q = sectionSaves.get(headId);
    if (!q) return;
    sectionSaves.delete(headId);
    const p = project();
    const base = sectionBase.get(headId) || [];
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        const d = await Backend.fetchShared(shareToken);
        if (!d) throw new Error('This link no longer works.');
        const head = d.project.sharedNotepad.find((b) => b.id === headId);
        if (!head) throw new Error('That section isn’t shared any more.');
        const merged = Store.mergeBlocks(base, q.blocks, sectionBlocks(d.project.sharedNotepad, headId));
        try {
          const res = await Backend.saveSharedSection(shareToken, headId, merged, d.project.notepadRev,
            head.share === 'anyone' ? visitorName() : null);
          sectionBase.set(headId, sectionBlocks(res.blocks, headId));
          Store.setSharedNotepad(p.id, res.blocks, res.rev);
          return;
        } catch (err) {
          if (!err.conflict) throw err;
        }
      }
      throw new Error('Someone else is editing. Please try again.');
    } catch (err) {
      toast(`Couldn’t save your edit: ${err.message || err}`, 6000);
      await pollNotepad(true);
      renderDetails();
    }
  };

  const pollNotepad = async (force = false) => {
    // Pick up other people's edits every so often (owner and visitors).
    if (!force && document.visibilityState !== 'visible') return;
    const p = project();
    if (!p) return;
    try {
      if (mode === 'shared' && shareToken) {
        if (sectionSaves.size) return; // our own edit is about to land; check again next time
        const d = await Backend.fetchShared(shareToken);
        if (!d || (!force && d.project.notepadRev === p.notepadRev)) return;
        const editing = $('#details').contains(document.activeElement);
        if (editing && !force) return; // don't redraw under someone's cursor
        Notepad.sections(d.project.sharedNotepad).forEach((sec) => { if (sec.head) sectionBase.set(sec.head.id, sec.blocks); });
        Store.setSharedNotepad(p.id, d.project.sharedNotepad, d.project.notepadRev);
      } else if (mode === 'owner' && p.shareToken && (p.notepadBlocks || []).some((b) => b.type === 'h' && b.share && b.share !== 'private')) {
        const d = await Backend.fetchNotepad(p.id);
        Store.refreshNotepad(p.id, d.blocks, d.rev);
      }
    } catch (_) { /* offline or not migrated yet: try again next time */ }
  };
  setInterval(pollNotepad, 15000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pollNotepad(); });

  const renderReadOnlyDetails = (panel, it) => {
    // Draws an item's details for share-link visitors.
    const isDir = it.type === 'dir';
    const pct = Store.progressOf(it.id);
    const text = (v) => {
      // Shows a description, or a placeholder when it is empty.
      return v ? el('p', { class: 'readonly-text' }, v) : el('p', { class: 'readonly-text muted' }, 'No description yet.');
    };
    panel.replaceChildren(
      detailsHead(it, pct),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Name'), el('p', { class: 'readonly-text' }, it.name)),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, isDir ? 'What is this folder?' : 'What is this file?'), text(it.description)),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'What does it do?'), text(it.purpose)),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Progress'),
        el('div', { class: 'progress-readout' }, meter(pct, 'meter-lg'), el('strong', {}, `${pct}%`)),
        Store.isComputed(it.id) ? el('span', { class: 'field-hint' }, 'Calculated from the files inside this folder.') : null),
      el('div', { class: 'details-foot' }, el('span', { class: 'muted' }, `Updated ${timeAgo(it.updatedAt)}`)));
  };

  const renderEditableDetails = (panel, it, p) => {
    // Draws the form for editing an item.
    const isDir = it.type === 'dir';
    const pct = Store.progressOf(it.id);
    const computed = Store.isComputed(it.id);

    const nameInput = el('input', {
      type: 'text', id: 'nameInput', value: it.name, autocomplete: 'off', spellcheck: 'false', maxlength: '300',
      oninput: (e) => {
        Store.updateItem(it.id, { name: e.target.value });
        // Refresh the header and icon picker (no text boxes in them) so the automatic icon follows the name.
        panel.querySelector('.details-head')?.replaceWith(detailsHead(it, Store.progressOf(it.id)));
        panel.querySelector('.icon-picker')?.replaceWith(iconPicker(it));
      },
      onblur: (e) => {
        if (!e.target.value.trim()) {
          Store.updateItem(it.id, { name: isDir ? 'new-folder' : 'new-file' });
          renderDetails();
        }
      },
      onkeydown: (e) => { if (e.key === 'Enter') $('#descInput').focus(); },
    });

    const desc = el('textarea', {
      id: 'descInput', rows: '3', maxlength: '5000',
      placeholder: isDir ? 'e.g. All the reusable UI components' : 'e.g. The login form component',
      oninput: (e) => Store.updateItem(it.id, { description: e.target.value }),
    });
    desc.value = it.description;

    const purpose = el('textarea', {
      id: 'purposeInput', rows: '3', maxlength: '5000',
      placeholder: isDir ? 'e.g. Keeps shared pieces out of individual pages' : 'e.g. Validates the email/password and calls the auth API',
      oninput: (e) => Store.updateItem(it.id, { purpose: e.target.value }),
    });
    purpose.value = it.purpose;

    /* progress */
    let progressBlock;
    if (computed) {
      progressBlock = el('div', { class: 'progress-computed' },
        el('div', { class: 'progress-readout' }, meter(pct, 'meter-lg'), el('strong', {}, `${pct}%`)),
        el('span', { class: 'field-hint' }, 'Calculated from the files inside this folder.'));
    } else {
      const setProgress = (v) => {
        // Saves a new progress value and redraws the form.
        Store.updateItem(it.id, { progress: v });
        renderDetails();
      };
      const num = el('input', {
        type: 'number', min: '0', max: '100', value: String(it.progress), class: 'num', 'aria-label': 'Progress percent',
        onchange: (e) => setProgress(e.target.value),
      });
      const range = el('input', {
        type: 'range', min: '0', max: '100', step: '5', value: String(it.progress), id: 'progressRange',
        'aria-label': 'Progress',
        oninput: (e) => {
          Store.updateItem(it.id, { progress: e.target.value });
          num.value = e.target.value;
          const s = status(Number(e.target.value));
          const badge = $('#statusBadge');
          badge.textContent = s.label;
          badge.className = `badge ${s.cls}`;
        },
      });
      progressBlock = el('div', { class: 'progress-edit' },
        el('div', { class: 'progress-row' }, range, el('span', { class: 'num-wrap' }, num, '%')),
        el('div', { class: 'quick' },
          ...[0, 25, 50, 75, 100].map((v) => el('button', {
            type: 'button', class: `chip ${it.progress === v ? 'on' : ''}`, onclick: () => setProgress(v),
          }, v === 100 ? 'Done' : `${v}%`))),
        isDir ? el('span', { class: 'field-hint' }, 'Empty folder — set by hand. Once it has files, this is calculated.') : null);
    }

    /* location */
    const locSelect = el('select', {
      id: 'locationSelect',
      onchange: (e) => {
        const target = e.target.value || null;
        if (!Store.moveItem(it.id, target)) {
          toast('Can’t move a folder inside itself.');
          renderDetails();
          return;
        }
        if (target) ui.collapsed.delete(target);
        expandAncestors(it.id);
        renderTree();
        renderDetails();
      },
    }, el('option', { value: '' }, '/ (project root)'));
    const addDirs = (parentId) => {
      // Adds every folder below this one to the location list, leaving out the item itself.
      for (const c of Store.children(p.id, parentId)) {
        if (c.type !== 'dir' || c.id === it.id) continue;
        locSelect.append(el('option', { value: c.id, selected: c.id === it.parentId }, `/${Store.path(c.id)}`));
        addDirs(c.id);
      }
    };
    addDirs(null);

    panel.replaceChildren(...[
      detailsHead(it, pct),
      field('Name', nameInput),
      isDir ? null : iconPicker(it),
      field(isDir ? 'What is this folder?' : 'What is this file?', desc),
      field('What does it do?', purpose),
      el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Progress'), progressBlock),
      field('Location', locSelect),
      isDir ? el('div', { class: 'details-actions' },
        el('button', { type: 'button', class: 'btn', onclick: () => addNew('file', it.id) }, '+ File here'),
        el('button', { type: 'button', class: 'btn', onclick: () => addNew('dir', it.id) }, '+ Folder here')) : null,
      el('div', { class: 'details-foot' },
        el('span', { class: 'muted' }, `Updated ${timeAgo(it.updatedAt)}`),
        el('button', { type: 'button', class: 'btn danger', onclick: () => removeItem(it.id) }, isDir ? 'Delete folder' : 'Delete file')),
    ].filter(Boolean));
  };

  const removeItem = async (id) => {
    // Deletes an item after asking for confirmation.
    const it = Store.item(id);
    if (!it || !editable()) return;
    const isDir = it.type === 'dir';
    const count = isDir ? Store.children(it.projectId, id).length : 0;
    const msg = isDir && count
      ? `“${it.name}” and everything inside it will be removed. You can undo this with ${MOD}Z until you reload the page.`
      : `“${it.name}” will be removed. You can undo this with ${MOD}Z until you reload the page.`;
    if (!(await askConfirm(isDir ? 'Delete folder?' : 'Delete file?', msg))) return;
    if (!Store.item(id)) return;
    const parent = it.parentId;
    Store.deleteItem(id);
    ui.selectedId = parent;
    renderTree();
    renderDetails();
  };

  /* ---------- undo / redo ---------- */

  const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const capitalize = (s) => {
    // Makes the first letter upper case.
    return s.charAt(0).toUpperCase() + s.slice(1);
  };

  const renderHistory = () => {
    // Updates the undo and redo buttons.
    const h = Store.history();
    const undoBtn = $('#undoBtn');
    const redoBtn = $('#redoBtn');
    undoBtn.disabled = !editable() || !h.canUndo;
    redoBtn.disabled = !editable() || !h.canRedo;
    undoBtn.title = h.canUndo ? `Undo ${h.undoLabel} (${MOD}Z)` : `Nothing to undo (${MOD}Z)`;
    redoBtn.title = h.canRedo ? `Redo ${h.redoLabel} (${MOD}⇧Z)` : `Nothing to redo (${MOD}⇧Z)`;
  };

  const undoRedo = (which) => {
    // Runs "undo" or "redo", then selects what changed.
    if (!editable()) return;
    if (ui.renamingId) finishRename(true); // commit an open inline rename first, so it's undoable too
    const res = which === 'undo' ? Store.undo() : Store.redo();
    if (!res) return;
    if (res.itemId) {
      ui.selectedId = res.itemId;
      expandAncestors(res.itemId);
    } else if (!Store.item(ui.selectedId)) {
      ui.selectedId = null;
    }
    renderAll();
    toast(`${which === 'undo' ? 'Undid' : 'Redid'}: ${res.label}`);
  };

  $('#undoBtn').addEventListener('click', () => undoRedo('undo'));
  $('#redoBtn').addEventListener('click', () => undoRedo('redo'));

  // ⌘Z / ⌘⇧Z (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y on Windows). Inside a text box, leave the
  // browser's own text undo alone.
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    const isUndo = key === 'z' && !e.shiftKey;
    const isRedo = (key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey && !e.metaKey);
    if (!isUndo && !isRedo) return;
    if (!editable() || document.querySelector('dialog[open]')) return;
    const typing = e.target.closest?.('textarea, [contenteditable], input:not([type]), input[type="text"], input[type="search"], input[type="number"]');
    if (typing) return;
    e.preventDefault();
    undoRedo(isUndo ? 'undo' : 'redo');
  });

  const renderAll = () => {
    // Redraws the whole page.
    renderShell();
    renderSummary();
    renderTree();
    renderDetails();
  };

  // Data changed: refresh everything except the details form while the user is typing in it.
  Store.onChange(() => {
    const p = project();
    if (mode === 'owner' && p && p.id !== ui.activeProjectId) {
      ui.activeProjectId = p.id;
      saveUi();
    }
    renderShell();
    renderSummary();
    renderTree();
    if (!$('#details').contains(document.activeElement)) renderDetails();
  });

  Store.onError((err) => toast(`Couldn’t save your change: ${err.message || err}`, 6000));

  /* ---------- loading data ---------- */

  const loadAccount = async () => {
    // Loads the signed-in user's projects and shows them, or the load error screen.
    mode = 'loading';
    renderShell();
    try {
      const data = await Backend.fetchAll();
      Store.reset(data, { writable: true, activeProjectId: ui.activeProjectId });
      mode = 'owner';
    } catch (err) {
      console.error(err);
      Store.reset({}, { writable: false });
      mode = 'loadError';
    }
    ui.selectedId = null;
    renderAll();
    if (mode === 'owner') {
      renderLegacyBanner();
      runAfterLogin();
    }
  };

  const openShared = async (token) => {
    // Loads and shows the project behind a share link.
    mode = 'loading';
    renderShell();
    try {
      const data = /^[0-9a-f-]{36}$/i.test(token) ? await Backend.fetchShared(token) : null;
      if (!data) throw new Error('not found');
      Store.reset({ projects: [data.project], items: data.items }, { writable: false });
      mode = 'shared';
      document.title = `${data.project.name} · ProjectPlanner`;
    } catch (err) {
      Store.reset({}, { writable: false });
      mode = 'badShare';
    }
    renderAll();
  };

  /* ---------- projects saved in this browser before accounts ---------- */

  const renderLegacyBanner = () => {
    // Offers to move projects saved in this browser from before accounts existed.
    const banner = $('#legacyBanner');
    const legacy = mode === 'owner' && !sessionStorage.getItem(LEGACY_DISMISSED_KEY) ? Store.readLegacyLocal() : [];
    banner.hidden = !legacy.length;
    if (!legacy.length) return;
    const names = legacy.map((l) => `“${l.project.name}”`).join(', ');
    $('#legacyText').textContent = legacy.length === 1
      ? `${names} is saved only in this browser, from before you had an account.`
      : `${legacy.length} projects (${names}) are saved only in this browser, from before you had an account.`;
  };

  $('#legacyMoveBtn').addEventListener('click', () => {
    const legacy = Store.readLegacyLocal();
    let first = null;
    for (const l of legacy) {
      const p = Store.importProject(l, { activate: false, undoable: false });
      first = first || p;
    }
    Store.markLegacyMoved();
    if (first) Store.setActiveProject(first.id);
    $('#legacyBanner').hidden = true;
    toast(`Moved ${legacy.length} project${legacy.length === 1 ? '' : 's'} to your account.`);
  });

  $('#legacyDismissBtn').addEventListener('click', () => {
    sessionStorage.setItem(LEGACY_DISMISSED_KEY, '1');
    $('#legacyBanner').hidden = true;
  });

  /* ---------- project actions ---------- */

  const newProject = async () => {
    // Asks for a name and creates a project, logging in first if needed.
    if (!requireLogin('new-project')) return;
    const name = await askText('New project name');
    if (name) {
      Store.addProject(name);
      ui.selectedId = null;
      renderAll();
    }
  };

  const openImport = () => {
    // Opens the file picker for importing, logging in first if needed.
    if (requireLogin('import', 'Log in to import a project')) $('#importInput').click();
  };

  const shareUrl = (token) => {
    // Builds the link for a share token.
    return `${location.origin}${location.pathname}?share=${token}`;
  };

  const renderShareDialog = () => {
    // Fills the share dialog: create a link, or copy or turn off the existing one.
    const p = project();
    const body = $('#shareBody');
    if (!p) return;
    if (!p.shareToken) {
      body.replaceChildren(
        el('h3', {}, 'Share this project'),
        el('p', { class: 'muted' }, 'Create a link anyone can use to view this project without an account. They can edit only notepad sections marked “can edit”, and some of those need a login.'),
        el('div', { class: 'dialog-actions' },
          el('button', { type: 'button', class: 'btn ghost', 'data-close': true }, 'Cancel'),
          el('button', {
            type: 'button', class: 'btn primary',
            onclick: () => { Store.setSharing(p.id, true); renderShareDialog(); },
          }, 'Create link')));
      return;
    }
    const url = shareUrl(p.shareToken);
    const input = el('input', { type: 'text', readonly: true, value: url, class: 'share-url', onfocus: (e) => e.target.select() });
    body.replaceChildren(
      el('h3', {}, 'Share this project'),
      el('p', { class: 'muted' }, 'Anyone with this link can view this project. They can edit only notepad sections marked “can edit”, and some of those need a login.'),
      el('div', { class: 'share-row' },
        input,
        el('button', {
          type: 'button', class: 'btn primary',
          onclick: async (e) => {
            try {
              await navigator.clipboard.writeText(url);
            } catch (_) {
              input.select();
              document.execCommand('copy');
            }
            e.target.textContent = 'Copied';
            setTimeout(() => (e.target.textContent = 'Copy'), 1500);
          },
        }, 'Copy')),
      el('div', { class: 'dialog-actions spread' },
        el('button', {
          type: 'button', class: 'btn danger',
          onclick: () => {
            Store.setSharing(p.id, false);
            renderShareDialog();
            toast('Link turned off. The old link no longer works.');
          },
        }, 'Stop sharing'),
        el('button', { type: 'button', class: 'btn', 'data-close': true }, 'Done')));
  };

  /* ---------- events ---------- */

  $('#newProjectBtn').addEventListener('click', newProject);
  $('#loginBtn').addEventListener('click', () => requireLogin('', 'Log in to ProjectPlanner'));
  $('#accountBtn').addEventListener('click', () => toggleMenu($('#accountBtn'), $('#accountMenu'), { alignRight: true }));

  $('#signOutBtn').addEventListener('click', async () => {
    closeMenu();
    await Store.whenSaved();
    try {
      await Backend.signOut();
    } catch (err) {
      toast(`Couldn’t sign out: ${err.message}`);
    }
  });

  $('#projectSelect').addEventListener('change', (e) => {
    ui.selectedId = null;
    Store.setActiveProject(e.target.value);
    renderAll();
  });

  const openShareDialog = () => {
    // Opens the project's share link dialog.
    closeMenu();
    renderShareDialog();
    $('#shareDialog').showModal();
  };
  $('#shareProjectBtn').addEventListener('click', openShareDialog);

  $('#renameProjectBtn').addEventListener('click', async () => {
    closeMenu();
    const p = project();
    if (!p) return;
    const name = await askText('Rename project', p.name);
    if (name) Store.renameProject(p.id, name);
  });

  $('#deleteProjectBtn').addEventListener('click', async () => {
    closeMenu();
    const p = project();
    if (!p) return;
    const ok = await askConfirm('Delete project?',
      `“${p.name}” and all of its files and folders will be removed. You can undo this with ${MOD}Z until you reload the page.\n\nTip: use Export first if you want a backup.`,
      'Delete project');
    if (!ok) return;
    Store.deleteProject(p.id);
    ui.selectedId = null;
    renderAll();
  });

  $('#exportBtn').addEventListener('click', () => {
    const p = project();
    if (!p) return;
    const blob = new Blob([JSON.stringify(Store.exportProject(p.id), null, 2)], { type: 'application/json' });
    const a = el('a', {
      href: URL.createObjectURL(blob),
      download: `${p.name.replace(/[^\w.-]+/g, '_') || 'project'}.projectplanner.json`,
    });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('#importBtn').addEventListener('click', openImport);
  $('#importInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file || !editable()) return;
    try {
      const p = Store.importProject(JSON.parse(await file.text()));
      ui.selectedId = null;
      renderAll();
      toast(`Imported “${p.name}”.`);
    } catch (err) {
      toast(`Import failed: ${err.message}`, 5000);
    }
  });

  $('#welcome').addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (action === 'new-project') newProject();
    if (action === 'import') openImport();
  });

  $('#addFileBtn').addEventListener('click', () => addNew('file'));
  $('#addDirBtn').addEventListener('click', () => addNew('dir'));

  $('#bulkBtn').addEventListener('click', async () => {
    if (!editable()) return;
    const parentId = targetParentId();
    $('#bulkTarget').textContent = parentId ? `/${Store.path(parentId)}` : 'the project root';
    const dlg = $('#bulkDialog');
    $('#bulkInput').value = '';
    dlg.returnValue = '';
    dlg.showModal();
    if ((await waitForClose(dlg)) !== 'ok') return;
    const n = Store.bulkAdd(project().id, parentId, $('#bulkInput').value);
    if (parentId) ui.collapsed.delete(parentId);
    saveUi();
    renderTree();
    toast(n ? `Added ${n} item${n === 1 ? '' : 's'}.` : 'Nothing new to add.');
  });

  $('#searchInput').addEventListener('input', (e) => {
    ui.search = e.target.value.trim();
    renderTree();
  });

  $('#hideDone').checked = ui.hideDone;
  $('#hideDone').addEventListener('change', (e) => {
    ui.hideDone = e.target.checked;
    saveUi();
    renderTree();
  });

  const toggleFolder = (id) => {
    // Opens or closes a folder in the tree.
    ui.collapsed.has(id) ? ui.collapsed.delete(id) : ui.collapsed.add(id);
    saveUi();
    renderTree();
  };

  $('#tree').addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) return toggleFolder(toggle.dataset.toggle);
    if (e.target.closest('.row-rename')) return;
    const row = e.target.closest('.row');
    if (row) {
      select(row.dataset.id, { focusTree: true });
    } else if (ui.selectedId) {
      // Clicked empty space: clear the selection so new items go to the project root.
      ui.selectedId = null;
      renderTree();
      renderDetails();
    }
  });

  $('#tree').addEventListener('dblclick', (e) => {
    const row = e.target.closest('.row');
    if (!row || e.target.closest('[data-toggle]')) return;
    const it = Store.item(row.dataset.id);
    if (!it) return;
    if (editable()) startRename(it.id); // files and folders; open/close folders with the arrow or ← →
    else if (it.type === 'dir') toggleFolder(it.id); // read-only view: double-click still opens/closes
  });

  $('#tree').addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return; // e.g. the inline rename box
    if (e.key === 'F2' && ui.selectedId && editable()) {
      e.preventDefault();
      startRename(ui.selectedId);
      return;
    }
    const rows = [...document.querySelectorAll('#tree .row')];
    if (!rows.length) return;
    const idx = rows.findIndex((r) => r.dataset.id === ui.selectedId);
    const it = Store.item(ui.selectedId);
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        select(rows[Math.min(rows.length - 1, idx + 1)].dataset.id, { focusTree: true });
        break;
      case 'ArrowUp':
        e.preventDefault();
        select(rows[Math.max(0, idx - 1)].dataset.id, { focusTree: true });
        break;
      case 'ArrowRight':
        if (it && it.type === 'dir' && ui.collapsed.has(it.id)) toggleFolder(it.id);
        break;
      case 'ArrowLeft':
        if (it && it.type === 'dir' && !ui.collapsed.has(it.id)) toggleFolder(it.id);
        else if (it && it.parentId) select(it.parentId, { focusTree: true });
        break;
      case 'Enter':
        if (it && editable()) { e.preventDefault(); $('#nameInput')?.focus(); }
        break;
      case 'Delete':
      case 'Backspace':
        if (it && editable()) { e.preventDefault(); removeItem(it.id); }
        break;
    }
  });

  // Send any pending edits before the tab goes away, and warn if they haven't finished.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') Store.flushAll();
  });
  window.addEventListener('beforeunload', (e) => {
    if (!Store.hasUnsaved()) return;
    Store.flushAll();
    e.preventDefault();
    e.returnValue = '';
  });

  /* ---------- start ---------- */

  if (!Backend.configured) {
    mode = 'setup';
    renderAll();
  } else {
    let started = false;
    Backend.onAuthChange((event, user) => {
      const prevId = ui.user && ui.user.id;
      ui.user = user;
      renderAccount();

      if (shareToken) {
        if (!started) { started = true; openShared(shareToken); } else renderDetails();
        return;
      }
      if (!started || (user && user.id) !== prevId) {
        started = true;
        if (user) {
          loadAccount();
        } else {
          Store.reset({}, { writable: false });
          mode = 'signedOut';
          $('#legacyBanner').hidden = true;
          renderAll();
        }
      }
    });
  }
})();
