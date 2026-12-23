/*
 * Store: in-memory copy of the signed-in user's projects (or one shared project).
 * The UI reads from here synchronously. Every change is applied here first, then sent to
 * the backend in the background. Text edits are debounced so typing doesn't spam the server.
 *
 * Every user change is also recorded in an undo/redo history (see "history" below).
 *
 * Project = { id, name, shareToken, createdAt, updatedAt }
 * Item = {
 *   id, projectId, parentId (null = project root),
 *   type: 'file' | 'dir',
 *   name,
 *   description,   // what the file/folder is
 *   purpose,       // what it does
 *   progress,      // 0-100. For folders with files inside, this is computed instead.
 *   createdAt, updatedAt
 * }
 */
const Store = (() => {
  const LEGACY_KEY = 'projectplanner.v1'; // where projects lived before accounts existed
  const SAVE_DELAY = 600;
  const HISTORY_LIMIT = 100;
  const COALESCE_MS = 1500; // edits to the same field closer together than this become one undo step

  const listeners = new Set();
  const errorListeners = new Set();
  let state = { projects: [], items: {}, activeProjectId: null };
  let backend = null; // null = read-only / nothing to save to

  const uid = () => {
    // Makes a random id for a new project, item or line.
    return crypto.randomUUID();
  };
  const clamp = (n) => {
    // Turns any value into a whole percentage from 0 to 100.
    return Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
  };
  const findProject = (id) => {
    // Finds a loaded project by id, or null.
    return state.projects.find((p) => p.id === id) || null;
  };

  const emit = () => {
    // Tells every onChange listener that the data changed.
    listeners.forEach((fn) => fn());
  };
  const onChange = (fn) => {
    // Registers a function to call after every data change.
    listeners.add(fn);
  };
  const onError = (fn) => {
    // Registers a function to call with the error when a background save fails.
    errorListeners.add(fn);
  };

  let pendingWrites = 0;
  const persist = (fn) => {
    // Fire-and-forget a backend call; report failures to the UI.
    if (!backend) return;
    const b = backend; // the connection at the time of the change, even if the user signs out meanwhile
    pendingWrites++;
    Promise.resolve()
      .then(() => fn(b))
      .catch((err) => {
        console.error(err);
        errorListeners.forEach((l) => l(err));
      })
      .finally(() => pendingWrites--);
  };

  /* ---------- debounced item updates ---------- */

  const queued = new Map(); // itemId -> { patch, timer }

  const queueItemUpdate = (id, patch) => {
    // Collects edits to an item and saves them together once typing pauses.
    if (!backend) return;
    const q = queued.get(id) || { patch: {}, timer: null };
    Object.assign(q.patch, patch);
    clearTimeout(q.timer);
    q.timer = setTimeout(() => flushItem(id), SAVE_DELAY);
    queued.set(id, q);
  };

  const flushItem = (id) => {
    // Saves an item's queued edits now.
    const q = queued.get(id);
    if (!q) return;
    clearTimeout(q.timer);
    queued.delete(id);
    const patch = q.patch;
    persist((b) => b.updateItem(id, patch));
  };

  // Projects get the same treatment, for the notepad (typing notes would otherwise save per keystroke).
  const projQueued = new Map(); // projectId -> { patch, timer }

  const queueProjectUpdate = (id, patch) => {
    // Collects edits to a project and saves them together once typing pauses.
    if (!backend) return;
    const q = projQueued.get(id) || { patch: {}, timer: null };
    Object.assign(q.patch, patch);
    clearTimeout(q.timer);
    q.timer = setTimeout(() => flushProject(id), SAVE_DELAY);
    projQueued.set(id, q);
  };

  const flushProject = (id) => {
    // Saves a project's queued edits now.
    const q = projQueued.get(id);
    if (!q) return;
    clearTimeout(q.timer);
    projQueued.delete(id);
    const patch = q.patch;
    persist((b) => b.updateProject(id, patch));
  };

  const flushAll = () => {
    // Sends every queued item, project and notepad edit now.
    [...queued.keys()].forEach(flushItem);
    [...projQueued.keys()].forEach(flushProject);
    [...notepadQueued.keys()].forEach((pid) => flushNotepad(pid));
  };

  const dropQueued = (ids) => {
    // Forgets queued edits for items that are being deleted.
    ids.forEach((id) => {
      const q = queued.get(id);
      if (q) clearTimeout(q.timer);
      queued.delete(id);
    });
  };

  const hasUnsaved = () => {
    // Tells whether any edit is still queued or on its way to the database.
    return queued.size > 0 || projQueued.size > 0 || notepadQueued.size > 0 || pendingWrites > 0;
  };

  const whenSaved = async (timeout = 4000) => {
    // Send queued edits and wait (up to `timeout` ms) for in-flight saves to finish.
    flushAll();
    const start = Date.now();
    while (pendingWrites > 0 && Date.now() - start < timeout) {
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  /* ---------- history (undo / redo) ----------
   *
   * Each user action becomes one "change": the before/after snapshot of every project and item
   * it touched. Undo applies the "before" side, redo the "after" side:
   *   - missing on the target side → delete it
   *   - missing right now          → re-create it from the snapshot
   *   - present on both            → set only the fields this change actually altered
   *     (so undoing a rename never reverts a later progress edit or share link)
   */

  let undoStack = [];
  let redoStack = [];

  const clone = (o) => {
    // Makes a shallow copy for a history snapshot; null stays null.
    return o ? { ...o } : null;
  };

  const beginChange = (label, meta = {}) => {
    // Starts an undo step. "meta" can hold a coalesceKey for merging rapid edits.
    return { label, items: new Map(), projects: new Map(), time: Date.now(), ...meta };
  };

  const trackItem = (ch, id) => {
    // Call before mutating: remembers what the entity looked like.
    if (ch && !ch.items.has(id)) ch.items.set(id, { before: clone(state.items[id]), after: null });
  };
  const trackProject = (ch, id) => {
    // Call before mutating: remembers what the project looked like.
    if (ch && !ch.projects.has(id)) ch.projects.set(id, { before: clone(findProject(id)), after: null });
  };

  const commitChange = (ch) => {
    // Call after mutating: snapshots the result and pushes the change onto the undo stack.
    if (!ch || !backend) return;
    ch.items.forEach((e, id) => (e.after = clone(state.items[id])));
    ch.projects.forEach((e, id) => (e.after = clone(findProject(id))));

    // Merge rapid edits of the same field(s) of the same item (typing, dragging the slider).
    const last = undoStack[undoStack.length - 1];
    if (ch.coalesceKey && last && last.coalesceKey === ch.coalesceKey && ch.time - last.time < COALESCE_MS && !redoStack.length) {
      ch.items.forEach((e, id) => (last.items.get(id).after = e.after));
      ch.projects.forEach((e, id) => (last.projects.get(id).after = e.after));
      last.time = ch.time;
      return;
    }
    undoStack.push(ch);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
  };

  const clearHistory = () => {
    // Empties the undo and redo stacks.
    undoStack = [];
    redoStack = [];
  };

  const changedFields = (e) => {
    // Lists the fields a tracked edit altered, leaving out timestamps and the notepad.
    if (!e.before || !e.after) return [];
    // The notepad is edited by other people too and has its own merge-safe undo (see "notepad
    // document"), so project-level undo never touches it.
    const skip = new Set(['updatedAt', 'createdAt', 'teamTodos', 'teamRev', 'notepadBlocks', 'notepadRev', 'sharedNotepad']);
    return Object.keys({ ...e.before, ...e.after }).filter((k) => !skip.has(k) && e.before[k] !== e.after[k]);
  };

  const depth = (id) => {
    // Counts how many folders an item is nested inside.
    let d = 0;
    let cur = state.items[id];
    while (cur && cur.parentId) {
      d++;
      cur = state.items[cur.parentId];
    }
    return d;
  };

  const applyChange = (ch, side) => {
    // Moves the data to one side of a change ("undo" or "redo"), saves it, and returns what to select.
    flushAll(); // so pending typing saves can't land after (and overwrite) the undo
    if (ch.notepad) return applyNotepadChange(ch, side);
    const now = Date.now();
    const pick = (e) => {
      // Chooses the snapshot to restore: "before" for undo, "after" for redo.
      return side === 'undo' ? e.before : e.after;
    };

    const projCreate = [];
    const projUpdate = [];
    const projDelete = [];
    for (const [id, e] of ch.projects) {
      const target = pick(e);
      const cur = findProject(id);
      if (!target) {
        if (cur) projDelete.push(id);
      } else if (!cur) {
        projCreate.push({ ...target, updatedAt: now });
      } else {
        const patch = {};
        changedFields(e).forEach((k) => (patch[k] = target[k]));
        if (Object.keys(patch).length) projUpdate.push([id, { ...patch, updatedAt: now }]);
      }
    }

    const itemCreate = [];
    const itemUpdate = [];
    const itemDelete = [];
    for (const [id, e] of ch.items) {
      const target = pick(e);
      const cur = state.items[id];
      if (!target) {
        if (cur) itemDelete.push(id);
      } else if (!cur) {
        itemCreate.push({ ...target, updatedAt: now });
      } else {
        const patch = {};
        changedFields(e).forEach((k) => (patch[k] = target[k]));
        if (Object.keys(patch).length) itemUpdate.push([id, { ...patch, updatedAt: now }]);
      }
    }

    // Apply in memory.
    projCreate.forEach((p) => state.projects.push(p));
    state.projects.sort((a, b) => a.createdAt - b.createdAt);
    projUpdate.forEach(([id, patch]) => Object.assign(findProject(id), patch));
    itemCreate.forEach((i) => (state.items[i.id] = i));
    itemUpdate.forEach(([id, patch]) => Object.assign(state.items[id], patch));
    const goneItems = new Set();
    itemDelete.forEach((id) => [id, ...descendantIds(id)].forEach((d) => goneItems.add(d)));
    projDelete.forEach((pid) => {
      Object.values(state.items).forEach((i) => { if (i.projectId === pid) goneItems.add(i.id); });
    });
    dropQueued([...goneItems]);
    goneItems.forEach((id) => delete state.items[id]);
    state.projects = state.projects.filter((p) => !projDelete.includes(p.id));

    // Show the project the change happened in.
    const touchedProject = projCreate[0]?.id
      || [...ch.items.values()].map((e) => (pick(e) || e.before || e.after).projectId).find((pid) => findProject(pid))
      || projUpdate[0]?.[0];
    if (touchedProject && findProject(touchedProject)) state.activeProjectId = touchedProject;
    if (!findProject(state.activeProjectId)) state.activeProjectId = state.projects[0]?.id || null;

    // Save, in an order the database accepts (projects before items, parents before children).
    itemCreate.sort((a, b) => depth(a.id) - depth(b.id));
    persist(async (b) => {
      for (const p of projCreate) await b.upsertProject(p);
      for (const [id, patch] of projUpdate) await b.updateProject(id, patch);
      if (itemCreate.length) await b.upsertItems(itemCreate);
      for (const [id, patch] of itemUpdate) await b.updateItem(id, patch);
      if (itemDelete.length) await b.deleteItems(itemDelete);
      for (const id of projDelete) await b.deleteProject(id);
    });

    // Something worth selecting afterwards: the single item this change was about, if it still exists.
    const ids = [...ch.items.keys()];
    const focusItem = ids.length === 1 && state.items[ids[0]] ? ids[0] : null;
    emit();
    return { label: ch.label, itemId: focusItem, projectId: state.activeProjectId };
  };

  const undo = () => {
    // Undoes the latest change. Returns null if there is nothing to undo.
    const ch = undoStack.pop();
    if (!ch) return null;
    redoStack.push(ch);
    return applyChange(ch, 'undo');
  };

  const redo = () => {
    // Redoes the latest undone change. Returns null if there is nothing to redo.
    const ch = redoStack.pop();
    if (!ch) return null;
    undoStack.push(ch);
    return applyChange(ch, 'redo');
  };

  const history = () => {
    // Describes what undo and redo would do next, for the buttons.
    return {
      canUndo: !!backend && undoStack.length > 0,
      canRedo: !!backend && redoStack.length > 0,
      undoLabel: undoStack[undoStack.length - 1]?.label || '',
      redoLabel: redoStack[redoStack.length - 1]?.label || '',
    };
  };

  /* ---------- loading ---------- */

  const reset = ({ projects = [], items = [] } = {}, { writable = true, activeProjectId = null } = {}) => {
    // Replace everything (after sign-in, or when opening a share link).
    flushAll();
    clearHistory();
    state = { projects: [...projects].sort((a, b) => a.createdAt - b.createdAt), items: {}, activeProjectId: null };
    items.forEach((i) => (state.items[i.id] = i));
    notepadSynced.clear();
    state.projects.forEach((p) => notepadSynced.set(p.id, Array.isArray(p.notepadBlocks) ? p.notepadBlocks : []));
    state.activeProjectId = findProject(activeProjectId) ? activeProjectId : state.projects[0]?.id || null;
    backend = writable ? Backend : null;
    emit();
  };

  /* ---------- projects ---------- */

  const projects = () => {
    // Returns all loaded projects, oldest first.
    return state.projects;
  };

  const activeProject = () => {
    // Returns the project being shown, or null.
    return findProject(state.activeProjectId);
  };

  const setActiveProject = (id) => {
    // Switches to another project.
    state.activeProjectId = id;
    emit();
  };

  const addProject = (name) => {
    // Creates a project, makes it the active one and saves it.
    const now = Date.now();
    const p = { id: uid(), name: name.trim() || 'Untitled project', shareToken: null, notes: '', todos: [], teamTodos: [], teamTickMode: 'login', teamRev: 0, notepadBlocks: [], notepadRev: 0, createdAt: now, updatedAt: now };
    const ch = beginChange(`create project “${p.name}”`);
    trackProject(ch, p.id);
    state.projects.push(p);
    state.activeProjectId = p.id;
    commitChange(ch);
    emit();
    persist((b) => b.insertProject(p));
    return p;
  };

  const updateProject = (id, patch, { label = null, coalesceKey = null, debounce = false } = {}) => {
    // Changes fields of a project and saves them. Without a "label" the change can't be undone;
    // "debounce" waits for typing to pause before saving.
    const p = findProject(id);
    if (!p) return;
    const ch = label ? beginChange(label, { coalesceKey }) : null;
    trackProject(ch, id);
    Object.assign(p, patch, { updatedAt: Date.now() });
    commitChange(ch);
    emit();
    if (debounce) queueProjectUpdate(id, { ...patch, updatedAt: p.updatedAt });
    else persist((b) => b.updateProject(id, { ...patch, updatedAt: p.updatedAt }));
  };

  /* ---------- notepad: free-form notes + a to-do list per project ----------
   * Todo = { id, text, done }. The todos array is always replaced, never mutated, so undo
   * snapshots stay intact.
   */

  const NOTES_MAX = 20000;
  const TODO_MAX = 300;
  const todosOf = (p) => {
    // Returns a project's old-style to-do list, or an empty list.
    return Array.isArray(p.todos) ? p.todos : [];
  };

  const setNotes = (id, text) => {
    // Replaces a project's old-style notes text.
    updateProject(id, { notes: String(text).slice(0, NOTES_MAX) },
      { label: 'edit notes', coalesceKey: `${id}:notes`, debounce: true });
  };

  const addTodo = (id, text) => {
    // Adds an old-style to-do. Returns null if the text is empty or the list is full.
    const p = findProject(id);
    const t = String(text).trim().slice(0, 500);
    if (!p || !t || todosOf(p).length >= TODO_MAX) return null;
    const todo = { id: uid(), text: t, done: false };
    updateProject(id, { todos: [...todosOf(p), todo] }, { label: 'add to-do' });
    return todo;
  };

  const updateTodo = (id, todoId, patch) => {
    // Ticks, unticks or rewords an old-style to-do.
    const p = findProject(id);
    if (!p) return;
    const cur = todosOf(p).find((t) => t.id === todoId);
    if (!cur) return;
    const next = { ...cur, ...patch };
    if ('text' in patch) {
      next.text = String(patch.text).trim().slice(0, 500);
      if (!next.text || next.text === cur.text) return;
    }
    const label = 'done' in patch ? (patch.done ? 'tick off to-do' : 'untick to-do') : 'edit to-do';
    updateProject(id, { todos: todosOf(p).map((t) => (t.id === todoId ? next : t)) }, { label });
  };

  const removeTodo = (id, todoId) => {
    // Deletes an old-style to-do.
    const p = findProject(id);
    if (!p) return;
    updateProject(id, { todos: todosOf(p).filter((t) => t.id !== todoId) }, { label: 'delete to-do' });
  };

  const clearDoneTodos = (id) => {
    // Deletes every ticked old-style to-do.
    const p = findProject(id);
    if (!p || !todosOf(p).some((t) => t.done)) return;
    updateProject(id, { todos: todosOf(p).filter((t) => !t.done) }, { label: 'clear done to-dos' });
  };

  /* ---------- notepad document ----------
   * The notepad is a list of blocks:
   *   { id, type: 'p' | 'h' | 'bullet' | 'todo', html, done?, doneBy?, doneAt?,
   *     share?, access?, editedBy?, editedAt? }        (the last four only on headings)
   * Each heading starts a section; its `share` is 'private' (default), 'anyone' (via the share
   * link, no login, editors type a name) or 'link' (via the share link, must log in), and its
   * `access` is 'view' or 'edit'. Blocks above the first heading are always private.
   *
   * Visitors can edit shared sections, so the owner's saves never send a stale copy of the whole
   * page: each change is recorded as per-block before/after states and re-applied onto the
   * latest page on the server (with a revision check). Undo works the same way.
   */

  const BLOCK_MAX = 600;
  const BLOCK_TYPES = new Set(['p', 'h', 'bullet', 'todo']);
  const SHARE_MODES = new Set(['private', 'anyone', 'link']);
  const same = (a, b) => {
    // Compares two plain values by content.
    return JSON.stringify(a) === JSON.stringify(b);
  };
  const notepadSynced = new Map(); // projectId -> last page version known to be on the server
  const notepadQueued = new Map(); // projectId -> timer

  const cleanBlocks = (blocks) => {
    // Keeps only valid notepad lines and known fields, cut to the size limits.
    return (Array.isArray(blocks) ? blocks : []).slice(0, BLOCK_MAX)
      .filter((b) => b && BLOCK_TYPES.has(b.type))
      .map((b) => {
        const out = { id: String(b.id || uid()).slice(0, 64), type: b.type, html: String(b.html || '').slice(0, 4000) };
        if (b.type === 'todo') {
          out.done = !!b.done;
          if (b.done && b.doneBy) { out.doneBy = String(b.doneBy).slice(0, 60); out.doneAt = b.doneAt || null; }
        }
        if (b.type === 'h') {
          out.share = SHARE_MODES.has(b.share) ? b.share : 'private';
          if (out.share !== 'private') out.access = b.access === 'view' ? 'view' : 'edit';
          if (b.editedBy) { out.editedBy = String(b.editedBy).slice(0, 60); out.editedAt = b.editedAt || null; }
        }
        return out;
      });
  };

  const diffBlocks = (beforeArr, afterArr) => {
    // Which blocks differ between two versions of a page, with their positions.
    const states = new Map();
    const b = new Map(beforeArr.map((t, i) => [t.id, { t, i }]));
    const a = new Map(afterArr.map((t, i) => [t.id, { t, i }]));
    for (const id of new Set([...b.keys(), ...a.keys()])) {
      const x = b.get(id);
      const y = a.get(id);
      if (x && y && same(x.t, y.t) && x.i === y.i) continue;
      states.set(id, {
        before: x ? x.t : null, beforeIndex: x ? x.i : -1, prevBefore: x ? (beforeArr[x.i - 1] || {}).id || null : null,
        after: y ? y.t : null, afterIndex: y ? y.i : -1, prevAfter: y ? (afterArr[y.i - 1] || {}).id || null : null,
      });
    }
    return states;
  };

  const applyBlockStates = (latest, states, side) => {
    // Re-apply recorded block changes onto a (possibly newer) page. side: 'redo' = forwards,
    // 'undo' = back. Inserts and moves go after the same neighbour as before; edits only touch the
    // fields this change altered, so other people's edits to the same line survive.
    let arr = (Array.isArray(latest) ? latest : []).map((t) => ({ ...t }));
    const placed = [];
    for (const [id, st] of states) {
      const target = side === 'undo' ? st.before : st.after;
      const base = (side === 'undo' ? st.after : st.before) || {};
      const cur = arr.findIndex((t) => t.id === id);
      if (!target) {
        if (cur >= 0) arr.splice(cur, 1);
        continue;
      }
      let next;
      if (cur < 0) {
        next = { ...target };
      } else {
        next = { ...arr[cur] };
        for (const k of new Set([...Object.keys(base), ...Object.keys(target)])) {
          if (!same(base[k], target[k])) {
            if (target[k] === undefined) delete next[k];
            else next[k] = target[k];
          }
        }
        arr.splice(cur, 1);
      }
      placed.push({ block: next, prev: side === 'undo' ? st.prevBefore : st.prevAfter, index: side === 'undo' ? st.beforeIndex : st.afterIndex });
    }
    // Put changed blocks back in order of their target index, after their recorded neighbour.
    placed.sort((x, y) => x.index - y.index);
    for (const { block, prev, index } of placed) {
      let at;
      if (prev === null) at = 0;
      else {
        const i = arr.findIndex((t) => t.id === prev);
        at = i >= 0 ? i + 1 : Math.min(Math.max(index, 0), arr.length);
      }
      arr.splice(at, 0, block);
    }
    return arr;
  };

  const setNotepad = (pid, blocks, { label = 'edit notepad', coalesce = true, record = true } = {}) => {
    // Save the page. Typing bursts become one undo step. `record: false` keeps it out of history.
    const p = findProject(pid);
    if (!p) return;
    const before = Array.isArray(p.notepadBlocks) ? p.notepadBlocks : [];
    const after = cleanBlocks(blocks);
    const states = diffBlocks(before, after);
    if (!states.size) return;
    p.notepadBlocks = after;
    if (backend && record) {
      const key = coalesce ? `${pid}:notepad` : null;
      const last = undoStack[undoStack.length - 1];
      const now = Date.now();
      if (key && last && last.coalesceKey === key && now - last.time < COALESCE_MS && !redoStack.length) {
        // Keep the original "before" of each block, take the newest "after".
        for (const [id, st] of states) {
          const prev = last.notepad.states.get(id);
          if (prev) Object.assign(prev, { after: st.after, afterIndex: st.afterIndex, prevAfter: st.prevAfter });
          else last.notepad.states.set(id, st);
        }
        last.time = now;
      } else {
        undoStack.push({ label, notepad: { pid, states }, coalesceKey: key, items: new Map(), projects: new Map(), time: now });
        if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
        redoStack = [];
      }
    }
    emit();
    queueNotepadSave(pid);
  };

  const queueNotepadSave = (pid, delay = SAVE_DELAY) => {
    // Schedules a notepad save, restarting the wait if one is already scheduled.
    if (!backend) return;
    clearTimeout(notepadQueued.get(pid));
    notepadQueued.set(pid, setTimeout(() => flushNotepad(pid), delay));
  };

  const flushNotepad = (pid) => {
    // Saves the notepad now: applies only the changed lines onto the latest page in the database.
    clearTimeout(notepadQueued.get(pid));
    notepadQueued.delete(pid);
    const p = findProject(pid);
    if (!p) return;
    const snapshot = Array.isArray(p.notepadBlocks) ? p.notepadBlocks : [];
    const states = diffBlocks(notepadSynced.get(pid) || [], snapshot);
    if (!states.size) return;
    persist(async (b) => {
      const res = await b.mutateNotepad(pid, (latest) => applyBlockStates(latest, states, 'redo'));
      notepadSynced.set(pid, res.blocks);
      p.notepadRev = res.rev;
      // Fold in anything typed while this save was on its way.
      const pending = diffBlocks(snapshot, p.notepadBlocks || []);
      const merged = applyBlockStates(res.blocks, pending, 'redo');
      if (!same(merged, p.notepadBlocks)) {
        p.notepadBlocks = merged;
        emit();
      }
      if (pending.size) queueNotepadSave(pid);
    });
  };

  const applyNotepadChange = (ch, side) => {
    // Undoes or redoes a notepad edit, keeping other people's edits.
    const { pid, states } = ch.notepad;
    const p = findProject(pid);
    if (!p) return null;
    p.notepadBlocks = applyBlockStates(p.notepadBlocks || [], states, side);
    state.activeProjectId = pid;
    emit();
    queueNotepadSave(pid, 0);
    return { label: ch.label, itemId: null, projectId: pid };
  };

  const refreshNotepad = (pid, blocks, rev) => {
    // A newer page from the server (polling). Local edits not yet saved are kept on top.
    const p = findProject(pid);
    if (!p || !Array.isArray(blocks) || rev == null || rev <= (p.notepadRev || 0)) return false;
    const pending = diffBlocks(notepadSynced.get(pid) || [], p.notepadBlocks || []);
    notepadSynced.set(pid, blocks);
    p.notepadRev = rev;
    p.notepadBlocks = applyBlockStates(blocks, pending, 'redo');
    emit();
    return true;
  };

  const setSharedNotepad = (pid, blocks, rev) => {
    // Read-only copy (share link): replace the shared sections shown to a visitor.
    const p = findProject(pid);
    if (!p) return;
    p.sharedNotepad = Array.isArray(blocks) ? blocks : [];
    p.notepadRev = rev || 0;
    emit();
  };

  const renameProject = (id, name) => {
    // Renames a project; a blank name is ignored.
    if (name.trim()) updateProject(id, { name: name.trim() }, { label: 'rename project' });
  };

  const setSharing = (id, on) => {
    // Turn the share link on (new random token) or off (null). Returns the token.
    // Not undoable on purpose: undo would silently revive or break a link someone was sent.
    const token = on ? uid() : null;
    updateProject(id, { shareToken: token });
    return token;
  };

  const deleteProject = (id) => {
    // Deletes a project with everything in it, and drops its queued saves.
    const p = findProject(id);
    if (!p) return;
    const itemIds = Object.keys(state.items).filter((k) => state.items[k].projectId === id);
    const pq = projQueued.get(id);
    if (pq) { clearTimeout(pq.timer); projQueued.delete(id); }
    clearTimeout(notepadQueued.get(id));
    notepadQueued.delete(id);
    const ch = beginChange(`delete project “${p.name}”`);
    trackProject(ch, id);
    itemIds.forEach((k) => trackItem(ch, k));
    dropQueued(itemIds);
    itemIds.forEach((k) => delete state.items[k]);
    state.projects = state.projects.filter((x) => x.id !== id);
    if (state.activeProjectId === id) state.activeProjectId = state.projects[0]?.id || null;
    commitChange(ch);
    emit();
    persist((b) => b.deleteProject(id));
  };

  /* ---------- items ---------- */

  const item = (id) => {
    // Finds a file or folder by id, or null.
    return state.items[id] || null;
  };

  const sortItems = (a, b) => {
    // Orders folders before files, then by name with numbers in natural order.
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  };

  const children = (projectId, parentId) => {
    // Lists what is directly inside a folder (null = project root), sorted.
    return Object.values(state.items)
      .filter((i) => i.projectId === projectId && i.parentId === parentId)
      .sort(sortItems);
  };

  const newItem = (projectId, parentId, type, name) => {
    // Builds a file or folder with default values, without adding it to the project.
    const now = Date.now();
    return {
      id: uid(), projectId, parentId, type,
      name: name || (type === 'dir' ? 'new-folder' : 'new-file'),
      description: '', purpose: '', progress: 0, icon: null, createdAt: now, updatedAt: now,
    };
  };

  const addItem = ({ projectId, parentId = null, type, name }) => {
    // Adds a file or folder and saves it.
    const it = newItem(projectId, parentId, type, name);
    const ch = beginChange(type === 'dir' ? 'add folder' : 'add file');
    trackItem(ch, it.id);
    state.items[it.id] = it;
    commitChange(ch);
    emit();
    persist((b) => b.insertItems([it]));
    return it;
  };

  const EDIT_LABELS = { name: 'rename', description: 'edit description', purpose: 'edit “what it does”', progress: 'change progress', icon: 'change icon' };

  const updateItem = (id, patch) => {
    // Changes fields of a file or folder. Typing in one field counts as one undo step.
    const it = state.items[id];
    if (!it) return;
    if ('progress' in patch) patch.progress = clamp(patch.progress);
    const keys = Object.keys(patch).sort();
    const ch = beginChange(keys.length === 1 ? EDIT_LABELS[keys[0]] || 'edit' : 'edit', {
      coalesceKey: `${id}:${keys.join(',')}`,
    });
    trackItem(ch, id);
    Object.assign(it, patch, { updatedAt: Date.now() });
    commitChange(ch);
    emit();
    queueItemUpdate(id, { ...patch, updatedAt: it.updatedAt });
  };

  const descendantIds = (id) => {
    // Lists the ids of everything inside a folder, at any depth.
    const out = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      for (const i of Object.values(state.items)) {
        if (i.parentId === cur) {
          out.push(i.id);
          stack.push(i.id);
        }
      }
    }
    return out;
  };

  const deleteItem = (id) => {
    // Deletes an item and, for a folder, everything inside it.
    const it = state.items[id];
    if (!it) return;
    const all = [id, ...descendantIds(id)];
    const ch = beginChange(`delete “${it.name}”`);
    all.forEach((d) => trackItem(ch, d));
    dropQueued(all);
    all.forEach((d) => delete state.items[d]);
    commitChange(ch);
    emit();
    persist((b) => b.deleteItems([id])); // the database cascades to the contents
  };

  const moveItem = (id, newParentId) => {
    // Move an item to a new parent folder (null = root). Refuses to move a folder into itself.
    const it = state.items[id];
    if (!it) return false;
    if (newParentId === id || (newParentId && descendantIds(id).includes(newParentId))) return false;
    const ch = beginChange(`move “${it.name}”`);
    trackItem(ch, id);
    it.parentId = newParentId;
    it.updatedAt = Date.now();
    commitChange(ch);
    emit();
    queueItemUpdate(id, { parentId: newParentId, updatedAt: it.updatedAt });
    flushItem(id);
    return true;
  };

  const path = (id) => {
    // "src/components/Button.js" style path for an item.
    const parts = [];
    let cur = state.items[id];
    while (cur) {
      parts.unshift(cur.name);
      cur = cur.parentId ? state.items[cur.parentId] : null;
    }
    return parts.join('/');
  };

  const filesUnder = (projectId, folderId) => {
    // All files below a folder (or the whole project when folderId is null).
    if (folderId === null) {
      return Object.values(state.items).filter((i) => i.projectId === projectId && i.type === 'file');
    }
    return descendantIds(folderId).map((d) => state.items[d]).filter((i) => i.type === 'file');
  };

  const progressOf = (id) => {
    // Progress of an item. Files use their own value. A folder is the average of
    // every file inside it; an empty folder falls back to its own manual value.
    const it = state.items[id];
    if (!it) return 0;
    if (it.type === 'file') return it.progress;
    const files = filesUnder(it.projectId, id);
    if (!files.length) return it.progress;
    return Math.round(files.reduce((s, f) => s + f.progress, 0) / files.length);
  };

  const isComputed = (id) => {
    // Tells whether a folder's progress comes from files inside it rather than being set by hand.
    const it = state.items[id];
    return !!it && it.type === 'dir' && filesUnder(it.projectId, id).length > 0;
  };

  const projectStats = (projectId) => {
    // Counts a project's files and folders by status and averages its progress.
    const files = filesUnder(projectId, null);
    const dirs = Object.values(state.items).filter((i) => i.projectId === projectId && i.type === 'dir');
    const done = files.filter((f) => f.progress >= 100).length;
    const notStarted = files.filter((f) => f.progress === 0).length;
    const progress = files.length
      ? Math.round(files.reduce((s, f) => s + f.progress, 0) / files.length)
      : 0;
    return { files: files.length, dirs: dirs.length, done, notStarted, inProgress: files.length - done - notStarted, progress };
  };

  const bulkAdd = (projectId, parentId, text) => {
    // Bulk add from pasted paths, one per line, e.g.
    //   src/
    //   src/index.js
    //   README.md
    // Missing parent folders are created. A trailing "/" marks a folder.
    // Returns the number of items created.
    const created = [];
    const findChild = (pid, name, type) => {
      // Finds an existing item with this name and type inside a folder.
      return Object.values(state.items).find(
          (i) => i.projectId === projectId && i.parentId === pid && i.name === name && i.type === type
        );
    };
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const isDir = line.endsWith('/');
      const parts = line.replace(/^\.?\/+/, '').split('/').filter(Boolean);
      let pid = parentId;
      parts.forEach((name, idx) => {
        const last = idx === parts.length - 1;
        const type = last && !isDir ? 'file' : 'dir';
        let existing = findChild(pid, name, type);
        if (!existing) {
          existing = newItem(projectId, pid, type, name);
          state.items[existing.id] = existing;
          created.push(existing); // parents are always pushed before their children
        }
        pid = existing.id;
      });
    }
    if (created.length) {
      const ch = beginChange(`paste ${created.length} path${created.length === 1 ? '' : 's'}`);
      created.forEach((i) => ch.items.set(i.id, { before: null, after: null }));
      commitChange(ch);
      emit();
      persist((b) => b.insertItems(created));
    }
    return created.length;
  };

  /* ---------- import / export ---------- */

  const exportProject = (projectId) => {
    // Builds the backup file contents for a project.
    const p = findProject(projectId);
    const project = p && {
      name: p.name, createdAt: p.createdAt, notes: p.notes || '', todos: todosOf(p),
      teamTodos: Array.isArray(p.teamTodos) ? p.teamTodos : [], teamTickMode: p.teamTickMode || 'login',
      notepadBlocks: Array.isArray(p.notepadBlocks) ? p.notepadBlocks : [],
    };
    const items = Object.values(state.items).filter((i) => i.projectId === projectId);
    return { app: 'ProjectPlanner', version: 1, exportedAt: new Date().toISOString(), project, items };
  };

  const importProject = (data, { activate = true, undoable = true } = {}) => {
    // Imports an exported project as a new project (fresh ids, so it never overwrites).
    if (!data || !data.project || !Array.isArray(data.items)) {
      throw new Error('That file is not a ProjectPlanner export.');
    }
    const now = Date.now();
    const teamIdMap = {};
    const p = {
      id: uid(), name: String(data.project.name || 'Imported project').slice(0, 200), shareToken: null,
      notes: String(data.project.notes || '').slice(0, NOTES_MAX),
      todos: (Array.isArray(data.project.todos) ? data.project.todos : []).slice(0, TODO_MAX)
        .filter((t) => t && t.text)
        .map((t) => ({ id: uid(), text: String(t.text).slice(0, 500), done: !!t.done })),
      teamTodos: (Array.isArray(data.project.teamTodos) ? data.project.teamTodos : []).slice(0, TODO_MAX)
        .filter((t) => t && t.text)
        .map((t) => {
          const id = uid();
          teamIdMap[t.id] = id;
          return {
            id, text: String(t.text).slice(0, 500), done: !!t.done,
            ...(t.done && t.doneBy ? { doneBy: String(t.doneBy).slice(0, 60), doneAt: t.doneAt || null } : {}),
          };
        }),
      teamTickMode: data.project.teamTickMode === 'name' ? 'name' : 'login',
      teamRev: 0,
      createdAt: now, updatedAt: now,
    };
    p.notepadBlocks = cleanBlocks(data.project.notepadBlocks).map((b) => ({ ...b, id: uid() }));
    const idMap = {};
    data.items.forEach((i) => (idMap[i.id] = uid()));
    const items = data.items.map((i) => ({
      id: idMap[i.id],
      projectId: p.id,
      parentId: i.parentId ? idMap[i.parentId] || null : null,
      type: i.type === 'dir' ? 'dir' : 'file',
      name: String(i.name || 'unnamed').slice(0, 300),
      description: String(i.description || '').slice(0, 5000),
      purpose: String(i.purpose || '').slice(0, 5000),
      progress: clamp(i.progress),
      icon: typeof i.icon === 'string' && i.icon ? i.icon.slice(0, 40) : null,
      createdAt: Number(i.createdAt) || now,
      updatedAt: Number(i.updatedAt) || now,
    }));
    // Parents must be saved before children.
    const ordered = [];
    const byParent = new Map();
    items.forEach((i) => {
      const k = i.parentId || 'root';
      if (!byParent.has(k)) byParent.set(k, []);
      byParent.get(k).push(i);
    });
    const visit = (k) => {
      // Lists a folder's contents, each parent before its children.
      return (byParent.get(k) || []).forEach((i) => { ordered.push(i); visit(i.id); });
    };
    visit('root');

    const ch = undoable ? beginChange(`import “${p.name}”`) : null;
    trackProject(ch, p.id);
    ordered.forEach((i) => trackItem(ch, i.id));
    state.projects.push(p);
    ordered.forEach((i) => (state.items[i.id] = i));
    if (activate) state.activeProjectId = p.id;
    commitChange(ch);
    emit();
    persist(async (b) => {
      await b.insertProject(p);
      await b.insertItems(ordered);
    });
    return p;
  };

  /* ---------- projects saved in this browser before accounts ---------- */

  const readLegacyLocal = () => {
    // Reads projects saved in this browser before accounts existed; an empty list if there are none.
    try {
      const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
      if (!raw || !Array.isArray(raw.projects) || !raw.projects.length) return [];
      const items = Object.values(raw.items || {});
      return raw.projects.map((p) => ({
        project: { name: p.name },
        items: items.filter((i) => i.projectId === p.id),
      }));
    } catch (_) {
      return [];
    }
  };

  const markLegacyMoved = () => {
    // Keep a backup copy, but stop offering to move it.
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw) localStorage.setItem(`${LEGACY_KEY}.moved-backup`, raw);
    localStorage.removeItem(LEGACY_KEY);
  };

  return {
    onChange, onError, reset, flushAll, hasUnsaved, whenSaved,
    undo, redo, history,
    projects, activeProject, setActiveProject, addProject, renameProject, setSharing, deleteProject,
    setNotes, addTodo, updateTodo, removeTodo, clearDoneTodos,
    setNotepad, refreshNotepad, setSharedNotepad,
    mergeBlocks: (base, local, latest) => {
      // Applies the edits between "base" and "local" onto the "latest" version of a list of notepad lines.
      return applyBlockStates(latest, diffBlocks(base, local), 'redo');
    },
    item, children, addItem, updateItem, deleteItem, moveItem, path,
    progressOf, isComputed, projectStats, bulkAdd,
    exportProject, importProject,
    readLegacyLocal, markLegacyMoved,
  };
})();
