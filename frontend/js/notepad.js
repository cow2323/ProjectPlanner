/*
 * Notepad: a small block editor shown when nothing is selected.
 *
 * The page is a list of blocks (see Store "notepad document"): paragraphs, headings, bullets and
 * to-dos. Each heading starts a section with its own sharing: private, "share with anyone"
 * (share link, no login, editors type a name) or "people with link" (share link, must log in),
 * and "can view" or "can edit". Blocks above the first heading are always private.
 *
 *   Notepad.render(panel, project, ctx)        the owner's editor
 *   Notepad.renderShared(panel, project, ctx)  what share-link visitors see (and may edit)
 */
const Notepad = (() => {
  const PLACEHOLDER = {
    p: 'Write notes… add a heading to start a section you can share',
    h: 'Section heading',
    bullet: 'List item',
    todo: 'To-do',
  };
  const LIST_TYPES = new Set(['bullet', 'todo']);
  const SHARE = {
    private: { icon: '🔒', label: 'Private', hint: 'Only you' },
    anyone: { icon: '🌐', label: 'Share with anyone', hint: 'Anyone with the link · no login, they type their name to edit' },
    link: { icon: '🔗', label: 'People with link', hint: 'Anyone with the link · they log in to edit' },
  };
  const ICON = {
    bullet: '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="3" cy="4.5" r=".9" fill="currentColor" stroke="none"/><circle cx="3" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="3" cy="11.5" r=".9" fill="currentColor" stroke="none"/><path d="M6 4.5h8M6 8h8M6 11.5h8"/></svg>',
    todo: '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="11" height="11" rx="2"/><path d="m5 8 2 2 4-4.5"/></svg>',
  };

  /* ---------- html helpers ---------- */

  const esc = (s) => {
    // Escapes text so it can be used as HTML.
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };
  const newId = () => {
    // Makes a random id for a new line.
    return crypto.randomUUID();
  };
  const clone = (bs) => {
    // Copies a list of blocks so edits don't change the original.
    return bs.map((b) => ({ ...b }));
  };

  const cleanHtml = (html) => {
    // Keep only text, <b> and <i>. Everything else (pasted styles, scripts, links…) is dropped.
    // DOMParser documents are inert: nothing in them runs, so this is safe on untrusted input.
    const src = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html').body.firstChild;
    const out = document.createElement('div');
    const walk = (from, to) => {
      // Copies text, bold and italic from one element to another and unwraps everything else.
      for (const n of from.childNodes) {
        if (n.nodeType === Node.TEXT_NODE) {
          to.append(n.textContent);
        } else if (n.nodeType === Node.ELEMENT_NODE) {
          const tag = { B: 'b', STRONG: 'b', I: 'i', EM: 'i' }[n.tagName];
          if (tag) {
            const e = document.createElement(tag);
            walk(n, e);
            if (e.textContent) to.append(e);
          } else if (n.tagName !== 'BR') {
            walk(n, to);
          }
        }
      }
    };
    if (src) walk(src, out);
    return out.innerHTML.replace(/&nbsp;/g, ' ');
  };

  const plain = (html) => {
    // Returns the text of some HTML without its formatting.
    return new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html').body.textContent.replace(/ /g, ' ');
  };
  const isShared = (h) => {
    // Tells whether a block is a heading that share-link visitors can see.
    return !!h && h.type === 'h' && (h.share === 'anyone' || h.share === 'link');
  };

  const headingFor = (blocks, id) => {
    // The heading a block belongs to (null above the first heading).
    let h = null;
    for (const b of blocks) {
      if (b.type === 'h') h = b;
      if (b.id === id) return b.type === 'h' ? b : h;
    }
    return null;
  };

  const sections = (blocks) => {
    // Split a list of blocks into sections: [{ head, blocks }] (head null for the part above the first heading).
    const out = [{ head: null, blocks: [] }];
    for (const b of blocks) {
      if (b.type === 'h') out.push({ head: b, blocks: [] });
      else out[out.length - 1].blocks.push(b);
    }
    return out;
  };

  /* ---------- caret helpers ---------- */

  const caretEdge = (el, edge) => {
    // Tells whether the cursor is at the "start" or "end" of an element.
    const s = getSelection();
    if (!s.rangeCount || !s.isCollapsed || !el.contains(s.anchorNode)) return false;
    const r = document.createRange();
    r.selectNodeContents(el);
    if (edge === 'start') r.setEnd(s.anchorNode, s.anchorOffset);
    else r.setStart(s.anchorNode, s.anchorOffset);
    return r.toString().length === 0;
  };

  const placeCaret = (el, pos) => {
    // Puts the cursor in an element at "start", "end" or a character position.
    if (!el) return;
    el.focus();
    const s = getSelection();
    const r = document.createRange();
    if (typeof pos === 'number') {
      let left = pos;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        if (left <= node.length) {
          r.setStart(node, left);
          r.collapse(true);
          s.removeAllRanges();
          s.addRange(r);
          return;
        }
        left -= node.length;
      }
      pos = 'end';
    }
    r.selectNodeContents(el);
    r.collapse(pos === 'start');
    s.removeAllRanges();
    s.addRange(r);
  };

  /* ---------- the editor ---------- */

  const makeEditor = (opts) => {
    // A block editor over `blocks`.
    // opts = {
    //   ctx,                         // { el, timeAgo, toast }
    //   blocks,
    //   allowHeadings,               // owner: yes; visitors (inside one section): no
    //   onChange(blocks, { label, coalesce }),
    //   headingExtra(block) → Node,  // e.g. the share badge on a heading
    //   doneByName(blockId) → name|null,  // who is ticking (shown on shared to-dos)
    //   onFocus(editor),
    // }
    const { el } = opts.ctx;
    const st = { blocks: clone(opts.blocks.length ? opts.blocks : [{ id: newId(), type: 'p', html: '' }]), last: null };
    const root = el('div', { class: 'np-editor' });

    const indexOf = (id) => {
      // Finds a block's position in the editor, or -1.
      return st.blocks.findIndex((b) => b.id === id);
    };
    const textOf = (id) => {
      // Finds the text element of a block.
      return root.querySelector(`[data-block="${id}"] .np-text`);
    };

    const commit = (blocks, { focus = null, label = 'edit notepad', coalesce = false, redraw = true } = {}) => {
      // Replaces the blocks, reports the change and redraws, optionally moving the cursor.
      st.blocks = blocks.length ? blocks : [{ id: newId(), type: 'p', html: '' }];
      opts.onChange(clone(st.blocks), { label, coalesce });
      if (redraw) draw(focus);
    };

    const asType = (b, type) => {
      // Converts a block to another type, keeping only the fields that type uses.
      const nb = { id: b.id, type, html: b.html };
      if (type === 'todo') {
        nb.done = b.type === 'todo' ? !!b.done : false;
        if (nb.done && b.doneBy) { nb.doneBy = b.doneBy; nb.doneAt = b.doneAt; }
      }
      if (type === 'h') {
        nb.share = b.type === 'h' ? b.share || 'private' : 'private';
        if (b.type === 'h' && b.access) nb.access = b.access;
      }
      return nb;
    };

    const setType = (type) => {
      // Changes the current line's type; choosing the same type again makes it plain text.
      if (type === 'h' && !opts.allowHeadings) return;
      const i = indexOf(st.last);
      if (i < 0) {
        const nb = asType({ id: newId(), type: 'p', html: '' }, type);
        const blocks = clone(st.blocks);
        const last = blocks[blocks.length - 1];
        if (last && last.type === 'p' && !plain(last.html).trim()) blocks[blocks.length - 1] = { ...nb, id: last.id };
        else blocks.push(nb);
        commit(blocks, { focus: { id: blocks[blocks.length - 1].id, pos: 'end' }, label: 'change line type' });
        return;
      }
      const b = st.blocks[i];
      const next = b.type === type ? 'p' : type;
      const blocks = clone(st.blocks);
      blocks[i] = asType(b, next);
      commit(blocks, { focus: { id: b.id, pos: 'end' }, label: next === 'h' ? 'add section' : 'change line type' });
    };

    const inline = (cmd) => {
      // Applies bold or italic to the selected text.
      if (!root.contains(document.activeElement)) return;
      document.execCommand(cmd); // fires "input", which saves
    };

    const onEnter = (e, b, textEl) => {
      // Splits the line at the cursor, or ends the list on an empty list line.
      e.preventDefault();
      const s = getSelection();
      if (!s.rangeCount) return;
      const range = s.getRangeAt(0);
      if (!range.collapsed) range.deleteContents();
      const tail = document.createRange();
      tail.setStart(range.startContainer, range.startOffset);
      tail.setEnd(textEl, textEl.childNodes.length);
      const holder = document.createElement('div');
      holder.append(tail.extractContents());
      const beforeHtml = cleanHtml(textEl.innerHTML);
      const afterHtml = cleanHtml(holder.innerHTML);
      const i = indexOf(b.id);
      const blocks = clone(st.blocks);
      if (LIST_TYPES.has(b.type) && !plain(beforeHtml).trim() && !plain(afterHtml).trim()) {
        blocks[i] = asType(b, 'p'); // Enter on an empty list line ends the list
        commit(blocks, { focus: { id: b.id, pos: 'start' } });
        return;
      }
      blocks[i] = { ...blocks[i], html: beforeHtml };
      const nb = asType({ id: newId(), type: 'p', html: afterHtml }, LIST_TYPES.has(b.type) ? b.type : 'p');
      blocks.splice(i + 1, 0, nb);
      commit(blocks, { focus: { id: nb.id, pos: 'start' } });
    };

    const onBackspaceAtStart = (e, b) => {
      // Turns the line into plain text or, if it already is, joins it to the line above.
      const i = indexOf(b.id);
      if (b.type !== 'p') {
        e.preventDefault();
        st.last = b.id;
        setType(b.type); // same type again → plain text
        return;
      }
      if (i === 0) return;
      e.preventDefault();
      const blocks = clone(st.blocks);
      const prev = blocks[i - 1];
      const joinAt = plain(prev.html).length;
      prev.html = prev.html + cleanHtml(textOf(b.id).innerHTML);
      blocks.splice(i, 1);
      commit(blocks, { focus: { id: prev.id, pos: joinAt } });
    };

    const shortcut = (b, textEl) => {
      // Turns a line starting with "# ", "- " or "[] " into that type. Returns true if it did.
      if (b.type !== 'p') return false;
      const m = textEl.textContent.replace(/ /g, ' ').match(/^(- |\* |\[ ?\] |# )/);
      if (!m) return false;
      const type = m[1].startsWith('#') ? 'h' : m[1].startsWith('[') ? 'todo' : 'bullet';
      if (type === 'h' && !opts.allowHeadings) return false;
      // Keep the cursor where it was (minus the removed prefix), not at the start of the line.
      const s = getSelection();
      let caret = 0;
      if (s.rangeCount && textEl.contains(s.anchorNode)) {
        const r = document.createRange();
        r.selectNodeContents(textEl);
        r.setEnd(s.anchorNode, s.anchorOffset);
        caret = r.toString().length;
      }
      const rest = cleanHtml(textEl.innerHTML).replace(/^\s*(?:-|\*|\[ ?\]|#)\s/, '');
      const blocks = clone(st.blocks);
      blocks[indexOf(b.id)] = asType({ ...b, html: rest }, type);
      commit(blocks, { focus: { id: b.id, pos: Math.max(0, caret - m[1].length) }, label: 'change line type' });
      return true;
    };

    const onPaste = (e, b) => {
      // Pastes plain text, giving each line its own block.
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain') || '';
      const lines = text.replace(/\r/g, '').split('\n');
      document.execCommand('insertText', false, lines[0]);
      if (lines.length < 2) return;
      const i = indexOf(b.id);
      const blocks = clone(st.blocks);
      const type = LIST_TYPES.has(b.type) ? b.type : 'p';
      const added = lines.slice(1).map((l) => asType({ id: newId(), type: 'p', html: esc(l) }, type));
      blocks.splice(i + 1, 0, ...added);
      commit(blocks, { focus: { id: added[added.length - 1].id, pos: 'end' }, label: 'paste' });
    };

    const blockEl = (b) => {
      // Builds the row for one block.
      const row = el('div', { class: `np-block np-${b.type} ${b.type === 'todo' && b.done ? 'done' : ''}`, 'data-block': b.id });
      if (b.type === 'bullet') row.append(el('span', { class: 'np-dot', 'aria-hidden': 'true' }, '•'));
      if (b.type === 'todo') {
        row.append(el('input', {
          type: 'checkbox', class: 'np-check', checked: !!b.done,
          'aria-label': b.done ? 'Mark as not done' : 'Mark as done',
          onchange: (e) => {
            const name = e.target.checked ? opts.doneByName(b.id) : null;
            const blocks = st.blocks.map((x) => {
              if (x.id !== b.id) return { ...x };
              const { doneBy, doneAt, ...rest } = x;
              return e.target.checked
                ? { ...rest, done: true, ...(name ? { doneBy: name, doneAt: new Date().toISOString() } : {}) }
                : { ...rest, done: false };
            });
            commit(blocks, { label: e.target.checked ? 'tick off to-do' : 'untick to-do' });
          },
        }));
      }
      const body = el('div', { class: 'np-body' });
      const text = el('div', {
        class: 'np-text', contenteditable: 'true', spellcheck: 'true', role: 'textbox',
        'aria-label': PLACEHOLDER[b.type], 'data-placeholder': PLACEHOLDER[b.type],
      });
      text.innerHTML = cleanHtml(b.html);
      body.append(text);
      if (b.type === 'todo' && b.done && b.doneBy) {
        body.append(el('span', { class: 'todo-meta', title: b.doneAt ? new Date(b.doneAt).toLocaleString() : '' },
          `✓ ${b.doneBy}${b.doneAt ? ` · ${opts.ctx.timeAgo(Date.parse(b.doneAt))}` : ''}`));
      }
      if (b.type === 'h' && b.editedBy) {
        body.append(el('span', { class: 'todo-meta np-edited' },
          `Edited by ${b.editedBy}${b.editedAt ? ` · ${opts.ctx.timeAgo(Date.parse(b.editedAt))}` : ''}`));
      }
      row.append(body);
      if (b.type === 'h' && opts.headingExtra) row.append(opts.headingExtra(b));
      if (b.type === 'todo') {
        row.append(el('button', {
          type: 'button', class: 'todo-remove', title: 'Remove', 'aria-label': 'Remove to-do',
          onmousedown: (e) => e.preventDefault(),
          onclick: () => commit(st.blocks.filter((x) => x.id !== b.id).map((x) => ({ ...x })), { label: 'delete to-do' }),
        }, '×'));
      }
      return row;
    };

    const draw = (focus) => {
      // Redraws every block, optionally moving the cursor.
      root.replaceChildren(...st.blocks.map(blockEl));
      if (focus) placeCaret(textOf(focus.id), focus.pos);
    };

    const blockFor = (target) => {
      // Finds the block an element belongs to, or null.
      const row = target.closest('.np-block');
      return row ? st.blocks[indexOf(row.dataset.block)] : null;
    };

    root.addEventListener('focusin', (e) => {
      const b = blockFor(e.target);
      if (b) st.last = b.id;
      if (opts.onFocus) opts.onFocus(api);
    });
    root.addEventListener('input', (e) => {
      if (!e.target.classList.contains('np-text')) return;
      const b = blockFor(e.target);
      if (!b || shortcut(b, e.target)) return;
      b.html = cleanHtml(e.target.innerHTML);
      opts.onChange(clone(st.blocks), { label: 'edit notepad', coalesce: true });
    });
    root.addEventListener('keydown', (e) => {
      if (!e.target.classList.contains('np-text')) return;
      const b = blockFor(e.target);
      if (!b) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === 'b' || e.key === 'i')) {
        e.preventDefault();
        document.execCommand(e.key === 'b' ? 'bold' : 'italic');
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) return onEnter(e, b, e.target);
      if (e.key === 'Enter' && e.shiftKey) return e.preventDefault();
      if (e.key === 'Backspace' && caretEdge(e.target, 'start')) return onBackspaceAtStart(e, b);
      const i = indexOf(b.id);
      if (e.key === 'ArrowUp' && caretEdge(e.target, 'start') && i > 0) {
        e.preventDefault();
        placeCaret(textOf(st.blocks[i - 1].id), 'end');
      }
      if (e.key === 'ArrowDown' && caretEdge(e.target, 'end') && i < st.blocks.length - 1) {
        e.preventDefault();
        placeCaret(textOf(st.blocks[i + 1].id), 'start');
      }
    });
    root.addEventListener('paste', (e) => {
      if (!e.target.closest('.np-text')) return;
      const b = blockFor(e.target);
      if (b) onPaste(e, b);
    });
    root.addEventListener('mousedown', (e) => {
      if (e.target !== root) return; // the empty area under the last line
      e.preventDefault();
      placeCaret(textOf(st.blocks[st.blocks.length - 1].id), 'end');
    });

    const api = {
      root, draw, setType, inline, commit,
      blocks: () => {
        // Returns the current blocks.
        return st.blocks;
      },
      current: () => {
        // Returns the block that last had the cursor, or null.
        return st.blocks[indexOf(st.last)] || null;
      },
      focusBlock: (id, pos) => {
        // Puts the cursor in a block.
        return placeCaret(textOf(id), pos);
      },
    };
    draw(null);
    return api;
  };

  /* ---------- toolbar ---------- */

  const toolbar = (ctx, getEditor, { allowHeadings, extra = null }) => {
    // Builds the formatting toolbar.
    const { el } = ctx;
    const tool = (key, label, content, onUse, cls = '') => {
      // Builds one toolbar button.
      const btn = el('button', {
        type: 'button', class: `np-tool ${cls}`, title: label, 'aria-label': label, 'data-tool': key,
        onmousedown: (e) => e.preventDefault(), // keep the cursor where it is
        onclick: () => { const ed = getEditor(); if (ed) onUse(ed); refreshToolbar(bar, getEditor); },
      });
      if (content.startsWith('<svg')) btn.innerHTML = content;
      else btn.textContent = content;
      return btn;
    };
    const bar = el('div', { class: 'np-toolbar', role: 'toolbar', 'aria-label': 'Formatting' },
      tool('bold', 'Bold (⌘B)', 'B', (ed) => ed.inline('bold'), 'np-bold'),
      tool('italic', 'Italic (⌘I)', 'I', (ed) => ed.inline('italic'), 'np-italic'),
      el('span', { class: 'np-sep' }),
      allowHeadings ? tool('h', 'Section heading (each heading can be shared)', 'H', (ed) => ed.setType('h'), 'np-h') : null,
      tool('bullet', 'Bullet list', ICON.bullet, (ed) => ed.setType('bullet')),
      tool('todo', 'To-do', ICON.todo, (ed) => ed.setType('todo')),
      extra);
    liveBar = { bar, getEditor };
    return bar;
  };

  // One listener for whichever toolbar is on screen.
  let liveBar = null;
  document.addEventListener('selectionchange', () => {
    if (liveBar && liveBar.bar.isConnected) refreshToolbar(liveBar.bar, liveBar.getEditor);
  });

  const refreshToolbar = (bar, getEditor) => {
    // Highlights the buttons that match the current line and text.
    const ed = getEditor();
    const b = ed && ed.current();
    const inText = !!ed && ed.root.contains(document.activeElement);
    bar.querySelectorAll('.np-tool[data-tool]').forEach((btn) => {
      const k = btn.dataset.tool;
      const on = k === 'bold' || k === 'italic' ? inText && document.queryCommandState(k) : !!b && b.type === k;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    });
  };

  /* ---------- owner view ---------- */

  const docFrom = (p) => {
    // The saved page, or one converted from the old notes / to-dos / team to-dos.
    if (Array.isArray(p.notepadBlocks) && p.notepadBlocks.length) return { blocks: clone(p.notepadBlocks), converted: false };
    const blocks = [];
    (Array.isArray(p.todos) ? p.todos : []).forEach((t) =>
      blocks.push({ id: newId(), type: 'todo', html: esc(t.text), done: !!t.done }));
    const lines = String(p.notes || '').split('\n');
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.forEach((l) => blocks.push({ id: newId(), type: 'p', html: esc(l) }));
    const team = Array.isArray(p.teamTodos) ? p.teamTodos : [];
    if (team.length) {
      blocks.push({ id: newId(), type: 'h', html: 'Team to-do', share: p.teamTickMode === 'name' ? 'anyone' : 'link', access: 'edit' });
      team.forEach((t) => blocks.push({
        id: newId(), type: 'todo', html: esc(t.text), done: !!t.done,
        ...(t.done && t.doneBy ? { doneBy: t.doneBy, doneAt: t.doneAt || null } : {}),
      }));
    }
    return { blocks, converted: blocks.length > 0 };
  };

  let menuEl = null;
  const closeShareMenu = () => {
    // Closes the section sharing menu, if it is open.
    if (menuEl) menuEl.remove();
    menuEl = null;
  };
  document.addEventListener('mousedown', (e) => { if (menuEl && !menuEl.contains(e.target) && !e.target.closest('.np-share')) closeShareMenu(); });
  document.addEventListener('keydown', (e) => { if (menuEl && e.key === 'Escape') closeShareMenu(); });

  const render = (panel, p, ctx) => {
    // Draws the owner's notepad, first converting old-style notes if there are any.
    const { el } = ctx;
    closeShareMenu();
    const doc = docFrom(p);
    if (doc.converted) Store.setNotepad(p.id, doc.blocks, { record: false });
    let editor = null;

    const setHeading = (id, patch) => {
      // Changes a heading's sharing settings and saves.
      const blocks = editor.blocks().map((b) => {
        if (b.id !== id) return { ...b };
        const nb = { ...b, ...patch };
        if (nb.share === 'private') delete nb.access;
        else if (!nb.access) nb.access = 'edit'; // sharing defaults to "can edit"
        return nb;
      });
      editor.commit(blocks, { label: 'change sharing' });
      refreshCounts();
    };

    const openShareMenu = (b, anchor) => {
      // Opens the sharing menu for a heading below its badge.
      closeShareMenu();
      const cur = editor.blocks().find((x) => x.id === b.id) || b;
      const opt = (mode) => {
        // Builds the menu choice for one sharing mode.
        return el('button', {
          type: 'button', class: `menu-item np-share-opt ${(cur.share || 'private') === mode ? 'on' : ''}`, role: 'menuitemradio',
          'aria-checked': String((cur.share || 'private') === mode),
          onclick: () => { setHeading(b.id, { share: mode }); closeShareMenu(); },
        }, el('span', { class: 'np-share-icon' }, SHARE[mode].icon),
          el('span', { class: 'np-share-text' }, el('strong', {}, SHARE[mode].label), el('span', { class: 'muted' }, SHARE[mode].hint)));
      };
      const shared = isShared(cur);
      const access = (lvl, label) => {
        // Builds the "can view" or "can edit" choice.
        return el('button', {
          type: 'button', class: `chip ${shared && (cur.access || 'edit') === lvl ? 'on' : ''}`, disabled: !shared,
          onclick: () => { setHeading(b.id, { access: lvl }); closeShareMenu(); },
        }, label);
      };
      menuEl = el('div', { class: 'menu np-share-menu', role: 'menu', 'aria-label': 'Section sharing' },
        el('div', { class: 'menu-heading' }, 'Who can see this section'),
        opt('private'), opt('anyone'), opt('link'),
        el('div', { class: 'menu-sep' }),
        el('div', { class: 'np-access' }, el('span', { class: 'muted' }, 'Shared people'), access('view', 'Can view'), access('edit', 'Can edit')),
        p.shareToken ? null : el('div', { class: 'np-share-nolink' },
          el('span', { class: 'muted' }, 'This project has no share link yet.'),
          el('button', { type: 'button', class: 'link-btn inline', onclick: () => { closeShareMenu(); ctx.openShareDialog(); } }, 'Create share link')));
      document.body.append(menuEl);
      const r = anchor.getBoundingClientRect();
      menuEl.style.top = `${r.bottom + 6}px`;
      menuEl.style.left = `${Math.max(8, r.right - menuEl.offsetWidth)}px`;
      menuEl.querySelector('.np-share-opt.on')?.focus();
    };

    const shareBadge = (b) => {
      // Builds the badge that shows a heading's sharing and opens its menu.
      const mode = b.share || 'private';
      const label = mode === 'private' ? 'Private' : `${SHARE[mode].label} · ${b.access === 'view' ? 'can view' : 'can edit'}`;
      return el('button', {
        type: 'button', class: `np-share np-share-${mode}`, title: `${label}. Click to change who can see this section.`,
        'aria-label': `Sharing: ${label}`, 'aria-haspopup': 'menu',
        onmousedown: (e) => e.preventDefault(),
        onclick: (e) => openShareMenu(b, e.currentTarget),
      }, el('span', { 'aria-hidden': 'true' }, SHARE[mode].icon), el('span', { class: 'np-share-label' }, label));
    };

    editor = makeEditor({
      ctx, blocks: doc.blocks, allowHeadings: true,
      onChange: (blocks, o) => { Store.setNotepad(p.id, blocks, o); refreshCounts(); },
      headingExtra: shareBadge,
      doneByName: (id) => {
        // Names who ticks a to-do, in shared sections only.
        return isShared(headingFor(editor.blocks(), id)) ? ctx.userName() || 'You' : null;
      },
    });

    const clearDone = () => {
      // Deletes every ticked to-do.
      return editor.commit(editor.blocks().filter((b) => !(b.type === 'todo' && b.done)).map((b) => ({ ...b })), { label: 'clear done' });
    };
    const clearBtn = el('button', { type: 'button', class: 'link-btn np-clear', onmousedown: (e) => e.preventDefault(), onclick: clearDone });
    const counts = el('span', { class: 'muted np-counts' });
    const refreshCounts = () => {
      // Updates the to-do and shared-section counts.
      const bs = editor.blocks();
      const todos = bs.filter((b) => b.type === 'todo');
      const done = todos.filter((b) => b.done).length;
      const shared = bs.filter((b) => isShared(b)).length;
      counts.textContent = [todos.length ? `To-dos ${done}/${todos.length}` : null, shared ? `${shared} shared` : null].filter(Boolean).join(' · ');
      clearBtn.textContent = `Clear done (${done})`;
      clearBtn.hidden = !done;
    };
    refreshCounts();

    panel.replaceChildren(el('div', { class: 'notepad' },
      el('div', { class: 'notepad-head' }, el('h3', {}, 'Notepad'), el('span', { class: 'muted notepad-sub' }, p.name), counts),
      toolbar(ctx, () => editor, { allowHeadings: true, extra: clearBtn }),
      editor.root,
      el('p', { class: 'notepad-foot muted' },
        'Each heading starts a section; use its 🔒 badge to share it through the project’s share link. Text above the first heading is always private. Shortcuts: “# ” heading, “- ” list, “[] ” to-do.')));
  };

  /* ---------- share-link view ---------- */

  const renderShared = (panel, p, ctx) => {
    // ctx = { el, timeAgo, toast, user, name, setName(name), login(), saveSection(headId, blocks) }
    const { el } = ctx;
    const secs = sections(Array.isArray(p.sharedNotepad) ? p.sharedNotepad : []).filter((s) => s.head);
    let active = null;
    const editors = [];
    const needsName = secs.some((s) => s.head.access === 'edit' && s.head.share === 'anyone');

    const nameRow = needsName ? el('label', { class: 'field np-name' },
      el('span', { class: 'field-label' }, 'Your name (shown on your edits)'),
      el('input', {
        type: 'text', maxlength: '60', autocomplete: 'name', placeholder: 'Type your name to edit',
        value: ctx.name || '',
        onchange: (e) => ctx.setName(e.target.value.trim()),
      })) : null;

    const staticBlock = (b) => {
      // Builds a read-only row for one block.
      const row = el('div', { class: `np-block np-${b.type} ${b.type === 'todo' && b.done ? 'done' : ''}` });
      if (b.type === 'bullet') row.append(el('span', { class: 'np-dot', 'aria-hidden': 'true' }, '•'));
      if (b.type === 'todo') row.append(el('input', { type: 'checkbox', class: 'np-check', checked: !!b.done, disabled: true, 'aria-label': b.done ? 'Done' : 'Not done' }));
      const body = el('div', { class: 'np-body' });
      const t = el('div', { class: 'np-text np-static' });
      t.innerHTML = cleanHtml(b.html);
      body.append(t);
      if (b.type === 'todo' && b.done && b.doneBy) {
        body.append(el('span', { class: 'todo-meta' }, `✓ ${b.doneBy}${b.doneAt ? ` · ${ctx.timeAgo(Date.parse(b.doneAt))}` : ''}`));
      }
      row.append(body);
      return row;
    };

    const sectionEl = (s) => {
      // Builds one shared section, editable if its rules and this visitor allow it.
      const h = s.head;
      const canEditRule = h.access === 'edit';
      const needLogin = canEditRule && h.share === 'link' && !ctx.user;
      const needName = canEditRule && h.share === 'anyone' && !ctx.name;
      const editable = canEditRule && !needLogin && !needName;
      const title = el('div', { class: 'np-sec-title' });
      title.innerHTML = cleanHtml(h.html) || 'Untitled section';
      const head = el('div', { class: 'np-sec-head' },
        title,
        el('span', { class: `np-share np-share-${h.share}`, title: SHARE[h.share].hint },
          el('span', { 'aria-hidden': 'true' }, SHARE[h.share].icon),
          el('span', { class: 'np-share-label' }, canEditRule ? 'Can edit' : 'View only')));
      const wrap = el('section', { class: 'np-section', 'data-section': h.id }, head);
      if (h.editedBy) wrap.append(el('span', { class: 'todo-meta np-edited' }, `Edited by ${h.editedBy}${h.editedAt ? ` · ${ctx.timeAgo(Date.parse(h.editedAt))}` : ''}`));
      if (needLogin) {
        wrap.append(el('div', { class: 'team-notice' },
          el('span', {}, 'Log in to edit this section.'),
          el('button', { type: 'button', class: 'btn primary', onclick: ctx.login }, 'Log in')));
      } else if (needName) {
        wrap.append(el('p', { class: 'muted np-hint' }, 'Type your name above to edit this section.'));
      }
      if (editable) {
        const ed = makeEditor({
          ctx, blocks: s.blocks, allowHeadings: false,
          onChange: (blocks) => ctx.saveSection(h.id, blocks),
          doneByName: () => {
            // Names the visitor who ticks a to-do.
            return h.share === 'link' ? ctx.user && ctx.user.name : ctx.name;
          },
          onFocus: (e) => { active = e; },
        });
        editors.push(ed);
        wrap.append(ed.root);
      } else {
        wrap.append(el('div', { class: 'np-editor np-readonly' },
          ...(s.blocks.length ? s.blocks.map(staticBlock) : [el('p', { class: 'muted np-hint' }, 'Nothing here yet.')])));
      }
      return wrap;
    };

    const body = secs.map(sectionEl);
    panel.replaceChildren(el('div', { class: 'notepad' },
      el('div', { class: 'notepad-head' }, el('h3', {}, 'Shared notes'), el('span', { class: 'muted notepad-sub' }, p.name)),
      editors.length ? toolbar(ctx, () => active || editors[0], { allowHeadings: false }) : null,
      nameRow,
      ...body,
      el('p', { class: 'notepad-foot muted' }, 'Everyone with this link sees these sections and who changed what. Select a file or folder to see its details.')));
  };

  return { render, renderShared, cleanHtml, sections, docFrom };
})();
