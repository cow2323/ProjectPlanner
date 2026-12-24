/*
 * Store: in-memory copy of the signed-in user's projects (or one shared project).
 * The UI reads from here synchronously. Every change is applied here first, then sent to
 * the backend in the background (see "saving" below). Text edits wait for a pause in typing.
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
  let session = null; // what is saved where (see "saving"); null = read-only / nothing to save to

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
    // Registers a function to call with the error when a background save fails. A repeat of the same
    // failure is not reported again. err.willRetry tells whether it is tried again by itself.
    errorListeners.add(fn);
  };

  /* ---------- saving ----------
   *
   * Changes are not queued as requests. For each project we remember what the database is known to
   * hold, and a "pass" sends whatever differs from what is on screen, in an order the database
   * accepts: project, notepad, new items (parents first), changed fields, deletes. So a retry always
   * sends the newest values, and anything deleted meanwhile is simply not sent.
   *
   *   - One pass at a time per project; projects don't wait for each other.
   *   - No reply or a server error: tried again after 1 s, 2 s, 4 s ... up to 30 s. The request may
   *     have arrived all the same, so what it touched becomes "unsure" and is always sent again.
   *   - Rejected by the database (such as a name that is too long): sending it again can't help, so
   *     it waits, still unsaved, until the user changes that value. Everything else is still saved.
   *   - Nothing is sent once a different user is logged in, or none.
   *
   * known = {
   *   row,      // project fields in the database; undefined = never sent, null = unsure if it is there
   *   items,    // itemId -> its fields in the database, or null = unsure. A missing field is unsure too
   *   notepad,  // last page known to be in the database
   *   tried,    // pages sent since then without getting a reply
   *   refused,  // what was rejected -> the value (as JSON), so the same value isn't sent twice
   *   stuck,    // rejected deletes, tried again after the next change to the project
   * }
   * lane = { timer, running, changed, urgent, due, failures, notBefore, parked }  // one per unsaved project
   */

  const PROJECT_FIELDS = ['name', 'shareToken', 'notes', 'todos', 'teamTodos', 'teamTickMode'];
  const NEW_PROJECT = { notes: '', todos: [], teamTodos: [], teamTickMode: 'login' }; // the database's defaults
  const ITEM_FIELDS = ['parentId', 'name', 'description', 'purpose', 'progress', 'icon'];
  const RETRY_FIRST = 1000;
  const RETRY_MAX = 30000;
  const INSERT_BATCH = 500;
  const REV_GAP = 1000; // more than the visitors' edits we could have missed before a project was deleted
  const DELETE_BATCH = 100; // ids travel in the address of the request, which can't be too long
  const STOPPED = Symbol('stopped'); // thrown to end a pass whose session is over

  const pickFields = (o, fields) => {
    // Copies only the listed fields.
    return Object.fromEntries(fields.map((k) => [k, o[k]]));
  };

  const newKnown = (p = null, items = []) => {
    // Describes what the database holds for a project; without arguments, nothing yet.
    return {
      row: p ? pickFields(p, PROJECT_FIELDS) : undefined,
      items: new Map(items.map((i) => [i.id, pickFields(i, ITEM_FIELDS)])),
      notepad: p && Array.isArray(p.notepadBlocks) ? p.notepadBlocks : [],
      tried: [], refused: new Map(), stuck: new Set(),
    };
  };

  const newSession = (user) => {
    // Starts saving for a user, taking the data just loaded as what the database holds.
    const byProject = new Map(state.projects.map((p) => [p.id, []]));
    Object.values(state.items).forEach((i) => byProject.get(i.projectId)?.push(i));
    return {
      user, lanes: new Map(), told: new Set(),
      known: new Map(state.projects.map((p) => [p.id, newKnown(p, byProject.get(p.id))])),
    };
  };

  const knownOf = (s, pid) => {
    // Finds what the database holds for a project, starting a blank record for a new one.
    if (!s.known.has(pid)) s.known.set(pid, newKnown());
    return s.known.get(pid);
  };

  const isLive = (s) => {
    // Tells whether a session may still send: it is the current one and its user is still logged in.
    if (s !== session) return false;
    if (s.user === undefined) s.user = Backend.userId();
    return s.user === Backend.userId();
  };

  const notify = (err, willRetry) => {
    // Passes a save failure to the UI.
    console.error(err);
    err.willRetry = willRetry;
    errorListeners.forEach((l) => l(err));
  };

  const touch = (pid, { typing = false } = {}) => {
    // Call after changing a project or anything in it: saves it now, or once typing pauses.
    if (!session) return;
    const lane = session.lanes.get(pid) || { timer: null, running: false, changed: false, urgent: false, due: 0, failures: 0, notBefore: 0, parked: false };
    session.lanes.set(pid, lane);
    knownOf(session, pid).stuck.clear();
    lane.changed = true;
    lane.parked = false;
    if (!typing) lane.urgent = true;
    lane.due = lane.urgent ? 0 : Date.now() + SAVE_DELAY;
    schedule(session, pid, lane);
  };

  const schedule = (s, pid, lane) => {
    // Plans a project's next pass. While one is running this does nothing; it plans the next itself.
    if (lane.running) return;
    clearTimeout(lane.timer);
    const wait = Math.max(lane.due, lane.notBefore) - Date.now();
    if (wait > 0) {
      lane.timer = setTimeout(() => runPass(s, pid, lane), wait);
      return;
    }
    lane.running = true;
    Promise.resolve().then(() => runPass(s, pid, lane)); // changes made in the same moment go together
  };

  const runPass = async (s, pid, lane) => {
    // Sends a project's unsaved changes, then decides whether it is done, tries again or waits.
    lane.running = true;
    lane.changed = false;
    lane.urgent = false;
    const pass = { s, pid, known: knownOf(s, pid), failed: false, told: new Set() };
    try {
      await sendChanges(pass);
    } catch (err) {
      if (err !== STOPPED) giveNotice(pass, err, true);
    }
    lane.running = false;
    if (!isLive(s)) {
      lane.parked = true; // reset() follows and tells the user what was lost
      return;
    }
    if (pass.failed) {
      lane.notBefore = Date.now() + Math.min(RETRY_MAX, RETRY_FIRST * 2 ** lane.failures);
      lane.failures++;
      schedule(s, pid, lane);
      return;
    }
    lane.failures = 0;
    lane.notBefore = 0;
    if (![...s.lanes.values()].some((l) => l.failures)) s.told.clear();
    if (isSaved(pass)) {
      s.lanes.delete(pid);
      if (!findProject(pid)) s.known.delete(pid);
    } else if (lane.changed) schedule(s, pid, lane);
    else lane.parked = true; // only rejected values are left
  };

  const giveNotice = (pass, err, willRetry) => {
    // Tells the user about a failure once: per outage if it is retried, else per pass.
    if (willRetry) pass.failed = true;
    const told = willRetry ? pass.s.told : pass.told;
    if (told.has(err.message)) return;
    told.add(err.message);
    notify(err, willRetry);
  };

  const isDuplicate = (err) => {
    // Tells whether an insert failed because the row is already there.
    return err.code === '23505' || /duplicate key/i.test(err.message || '');
  };

  const isRejected = (err) => {
    // Tells whether the database turned a request down for good, so sending it again can't help.
    // Anything unrecognised counts as temporary, as does an expired login (401).
    if (err.status === 401) return false;
    return /^(22|23|42|P0|PGRST[12])/.test(err.code || '') || [400, 409, 413, 422].includes(err.status);
  };

  const send = async (pass, fn, { duplicateOk = false } = {}) => {
    // Makes one request. Returns { ok, data }, or { ok: false } with "duplicate", or with "rejected"
    // and "splittable" (one bad value may be to blame), or with "offline" (no reply at all).
    if (!isLive(pass.s)) throw STOPPED;
    let data;
    let err = null;
    try {
      data = await fn(Backend);
    } catch (e) {
      err = e;
    }
    if (!isLive(pass.s)) throw STOPPED;
    if (!err) return { ok: true, data };
    if (duplicateOk && isDuplicate(err)) return { ok: false, duplicate: true };
    const rejected = isRejected(err);
    giveNotice(pass, err, !rejected);
    return { ok: false, rejected, splittable: /^2[23]/.test(err.code || '') || [400, 409, 413, 422].includes(err.status), offline: !rejected && !err.status };
  };

  const wasRefused = (known, key, value) => {
    // Tells whether the database already rejected exactly this value.
    return known.refused.get(key) === JSON.stringify(value);
  };

  const sendChanges = async (pass) => {
    // Sends everything unsaved in one project. A failure in one step doesn't stop the later ones,
    // unless they depend on it.
    const { pid, known } = pass;
    if (!findProject(pid)) {
      await sendProjectDelete(pass);
      return;
    }
    if (!known.row && !(await sendNewProject(pass))) return;
    const p = findProject(pid);
    if (!p) return; // deleted meanwhile; the next pass handles it
    await sendFields(pass, pid, known.row, p, PROJECT_FIELDS, (b, patch) => b.updateProject(pid, patch));
    await sendNotepad(pass);
    await sendNewItems(pass);
    await sendItemChanges(pass);
    await sendItemDeletes(pass);
  };

  const sendProjectDelete = async (pass) => {
    // Deletes a project from the database, if it may be there.
    const { pid, known } = pass;
    if (known.row === undefined || known.stuck.has(pid)) return;
    const res = await send(pass, (b) => b.deleteProject(pid));
    if (res.ok) Object.assign(known, newKnown());
    else if (res.rejected) known.stuck.add(pid);
    else {
      known.row = null;
      known.items.forEach((_, id) => known.items.set(id, null));
    }
  };

  const projectContent = (p) => {
    // Everything a new project is saved with, for telling whether a rejected one has changed.
    return [pickFields(p, PROJECT_FIELDS), p.notepadBlocks];
  };

  const sendNewProject = async (pass) => {
    // Creates the project in the database. Returns true once it is there.
    const { s, pid, known } = pass;
    const p = findProject(pid);
    // A project brought back by undo continues well past its last revision. Counting from 0 again
    // would let a visitor's old page pass the revision check later and overwrite newer text.
    const sent = { ...p, notepadRev: p.notepadRev ? p.notepadRev + REV_GAP : 0 };
    if (wasRefused(known, pid, projectContent(sent))) return false;
    const res = await send(pass, (b) => b.insertProject(sent, s.user), { duplicateOk: true });
    if (res.ok) {
      known.row = pickFields(sent, PROJECT_FIELDS);
      known.notepad = sent.notepadBlocks || [];
      known.tried = [];
      p.notepadRev = Math.max(p.notepadRev || 0, sent.notepadRev);
    } else if (res.duplicate) {
      // An earlier attempt got through. Its fields are sent again, but the notepad is merged as
      // usual, because visitors may have edited it since.
      known.row = { ...NEW_PROJECT };
    } else if (res.rejected) {
      known.refused.set(pid, JSON.stringify(projectContent(sent)));
    } else {
      known.row = null;
      known.tried.push(sent.notepadBlocks || []);
    }
    return !!known.row;
  };

  const sendFields = async (pass, id, inDb, now, fields, update) => {
    // Updates the fields of one row that differ from the database. If the database rejects several
    // at once they are sent one by one, so only the bad one stays unsaved. Returns false when offline.
    const { known } = pass;
    const attempt = async (keys) => {
      // Sends these fields with their current values.
      const patch = pickFields(now, keys);
      const res = await send(pass, (b) => update(b, { ...patch, updatedAt: now.updatedAt }));
      if (res.ok) Object.assign(inDb, patch);
      else if (res.rejected && res.splittable && keys.length > 1) {
        for (const k of keys) if (!(await attempt([k]))) return false;
      } else if (res.rejected) keys.forEach((k) => known.refused.set(`${id}.${k}`, JSON.stringify(patch[k])));
      else keys.forEach((k) => delete inDb[k]);
      return !res.offline;
    };
    const keys = fields.filter((k) => !same(inDb[k], now[k]) && !wasRefused(known, `${id}.${k}`, now[k]));
    return keys.length ? attempt(keys) : true;
  };

  const pendingBlocks = (known, page) => {
    // Works out the notepad edits not known to be saved, and returns a function that applies them to
    // the latest page. Pages sent without a reply are compared too, in case one of them arrived.
    const edits = [known.notepad, ...known.tried].map((from) => diffBlocks(from, page));
    return (latest) => edits.reduce((blocks, states) => applyBlockStates(blocks, states, 'redo'), latest);
  };

  const notepadChanged = (known, p) => {
    // Tells whether a project's notepad has edits that are not known to be saved.
    return known.tried.length > 0 || diffBlocks(known.notepad, p.notepadBlocks || []).size > 0;
  };

  const sendNotepad = async (pass) => {
    // Saves the notepad: applies only the changed lines onto the latest page in the database.
    const { s, pid, known } = pass;
    const p = findProject(pid);
    if (!p || !notepadChanged(known, p)) return;
    const sent = p.notepadBlocks || [];
    if (wasRefused(known, `${pid}.notepad`, sent)) return;
    const apply = pendingBlocks(known, sent);
    const res = await send(pass, (b) => b.mutateNotepad(pid, (latest) => {
      if (!isLive(s)) throw STOPPED; // the user changed between reading the page and saving it
      return apply(latest);
    }));
    if (res.rejected) known.refused.set(`${pid}.notepad`, JSON.stringify(sent));
    else if (!res.ok) {
      if (!known.tried.some((t) => same(t, sent))) known.tried.push(sent);
    } else {
      known.tried = [];
      if (res.data.rev <= (p.notepadRev || 0)) return; // a newer page was loaded meanwhile
      known.notepad = res.data.blocks;
      p.notepadRev = res.data.rev;
      // Fold in anything typed while this save was on its way.
      const merged = applyBlockStates(res.data.blocks, diffBlocks(sent, p.notepadBlocks || []), 'redo');
      if (!same(merged, p.notepadBlocks)) {
        p.notepadBlocks = merged;
        emit();
      }
    }
  };

  const itemsOf = (pid) => {
    // Lists a project's files and folders in no particular order.
    return Object.values(state.items).filter((i) => i.projectId === pid);
  };

  const sendNewItems = async (pass) => {
    // Creates the items that are not in the database, parents first. Items whose folder could not be
    // created wait for it.
    const { pid, known } = pass;
    const attempt = async (ids) => {
      // Creates these items in one request; if rejected, halves the list to find the bad ones.
      const rows = [];
      const inBatch = new Set();
      for (const id of ids) {
        const it = state.items[id];
        if (!it || (it.parentId && !known.items.get(it.parentId) && !inBatch.has(it.parentId))) continue;
        rows.push({ ...it });
        inBatch.add(id);
      }
      if (!rows.length) return true;
      let res = await send(pass, (b) => b.insertItems(rows), { duplicateOk: true });
      if (res.duplicate) res = await send(pass, (b) => b.upsertItems(rows)); // an earlier attempt got through
      if (res.ok) rows.forEach((i) => known.items.set(i.id, pickFields(i, ITEM_FIELDS)));
      else if (res.rejected && res.splittable && rows.length > 1) {
        const half = Math.ceil(rows.length / 2);
        const sentIds = rows.map((i) => i.id);
        return (await attempt(sentIds.slice(0, half))) && attempt(sentIds.slice(half));
      } else if (res.rejected) rows.forEach((i) => known.refused.set(i.id, JSON.stringify(pickFields(i, ITEM_FIELDS))));
      else rows.forEach((i) => known.items.set(i.id, null));
      return res.ok || !!res.rejected;
    };
    const ids = itemsOf(pid)
      .filter((i) => !known.items.get(i.id) && !wasRefused(known, i.id, pickFields(i, ITEM_FIELDS)))
      .map((i) => ({ id: i.id, depth: depth(i.id) }))
      .sort((a, b) => a.depth - b.depth)
      .map((x) => x.id);
    for (let i = 0; i < ids.length; i += INSERT_BATCH) {
      if (!(await attempt(ids.slice(i, i + INSERT_BATCH)))) return;
    }
  };

  const sendItemChanges = async (pass) => {
    // Updates changed items. A move waits until the new folder is in the database.
    const { pid, known } = pass;
    for (const { id } of itemsOf(pid)) {
      const it = state.items[id]; // may have been deleted during an earlier request
      const inDb = known.items.get(id);
      if (!it || !inDb) continue;
      const fields = it.parentId && !known.items.get(it.parentId) ? ITEM_FIELDS.filter((k) => k !== 'parentId') : ITEM_FIELDS;
      if (!(await sendFields(pass, id, inDb, it, fields, (b, patch) => b.updateItem(id, patch)))) return;
    }
  };

  const sendItemDeletes = async (pass) => {
    // Deletes items that are gone from the screen. The database deletes a folder's contents with it,
    // so a folder waits while something that was moved out of it is still inside there.
    const { pid, known } = pass;
    const keep = new Set();
    for (const { id } of itemsOf(pid)) {
      const inDb = known.items.get(id);
      if (!inDb) continue;
      if (inDb.parentId === undefined) return; // a move got no reply, so its place is unsure
      let up = inDb.parentId;
      while (up && !keep.has(up)) {
        keep.add(up);
        up = (known.items.get(up) || {}).parentId;
      }
    }
    const gone = new Set([...known.items.keys()].filter((id) => !state.items[id] && !keep.has(id) && !known.stuck.has(id)));
    const top = [...gone].filter((id) => !gone.has((known.items.get(id) || {}).parentId));
    for (let i = 0; i < top.length; i += DELETE_BATCH) {
      const res = await send(pass, (b) => b.deleteItems(top.slice(i, i + DELETE_BATCH)));
      if (res.ok) continue;
      gone.forEach((id) => (res.rejected ? known.stuck.add(id) : known.items.set(id, null)));
      return;
    }
    gone.forEach((id) => known.items.delete(id));
  };

  const isSaved = ({ pid, known }) => {
    // Tells whether the database is known to hold exactly what is on screen for a project.
    const p = findProject(pid);
    if (!p) return known.row === undefined;
    const matches = (inDb, now, fields) => !!inDb && fields.every((k) => same(inDb[k], now[k]));
    return matches(known.row, p, PROJECT_FIELDS) && !notepadChanged(known, p)
      && itemsOf(pid).every((i) => matches(known.items.get(i.id), i, ITEM_FIELDS))
      && [...known.items.keys()].every((id) => state.items[id]);
  };

  const flushAll = () => {
    // Sends every unsaved change now, without waiting for typing to pause or for the next retry.
    if (!session) return;
    session.lanes.forEach((lane, pid) => {
      if (lane.parked) return;
      lane.due = 0;
      lane.notBefore = 0;
      lane.urgent = true;
      schedule(session, pid, lane);
    });
  };

  const hasUnsaved = () => {
    // Tells whether any change is not known to be in the database: waiting, on its way, failed or rejected.
    return !!session && session.lanes.size > 0;
  };

  const whenSaved = async (timeout = 4000) => {
    // Sends every change now and waits (up to `timeout` ms) for the saves, including retries. Doesn't
    // wait for rejected values, which can't be saved until the user changes them.
    flushAll();
    const start = Date.now();
    while (session && [...session.lanes.values()].some((l) => !l.parked) && Date.now() - start < timeout) {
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
    if (!ch || !session) return;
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
        if (!cur) continue;
        projDelete.push(id);
        // Bringing it back must restore it as it is now: sharing and visitors' edits aren't undo steps.
        e[side === 'undo' ? 'after' : 'before'] = clone(cur);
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
    goneItems.forEach((id) => delete state.items[id]);
    state.projects = state.projects.filter((p) => !projDelete.includes(p.id));

    // Show the project the change happened in.
    const touchedProject = projCreate[0]?.id
      || [...ch.items.values()].map((e) => (pick(e) || e.before || e.after).projectId).find((pid) => findProject(pid))
      || projUpdate[0]?.[0];
    if (touchedProject && findProject(touchedProject)) state.activeProjectId = touchedProject;
    if (!findProject(state.activeProjectId)) state.activeProjectId = state.projects[0]?.id || null;

    new Set([...ch.projects.keys(), ...[...ch.items.values()].map((e) => (e.before || e.after).projectId)]).forEach((pid) => touch(pid));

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
      canUndo: !!session && undoStack.length > 0,
      canRedo: !!session && redoStack.length > 0,
      undoLabel: undoStack[undoStack.length - 1]?.label || '',
      redoLabel: redoStack[redoStack.length - 1]?.label || '',
    };
  };

  /* ---------- loading ---------- */

  const reset = ({ projects = [], items = [], userId = Backend.userId() } = {}, { writable = true, activeProjectId = null } = {}) => {
    // Replace everything (after sign-in, or when opening a share link). Nothing from before is sent
    // after this, because someone else may be logged in; the user is told if that loses a change.
    const lost = hasUnsaved();
    if (session) session.lanes.forEach((lane) => clearTimeout(lane.timer));
    clearHistory();
    state = { projects: [...projects].sort((a, b) => a.createdAt - b.createdAt), items: {}, activeProjectId: null };
    items.forEach((i) => (state.items[i.id] = i));
    state.activeProjectId = findProject(activeProjectId) ? activeProjectId : state.projects[0]?.id || null;
    session = writable ? newSession(userId) : null;
    if (lost) notify(new Error('you were signed out before all of your latest changes were saved.'), false);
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
    touch(p.id);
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
    touch(id, { typing: debounce });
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

  const BLOCK_TYPES = new Set(['p', 'h', 'bullet', 'todo']);
  const SHARE_MODES = new Set(['private', 'anyone', 'link']);
  const same = (a, b) => {
    // Compares two plain values by content.
    return a === b || JSON.stringify(a) === JSON.stringify(b);
  };

  const cleanBlocks = (blocks) => {
    // Keeps only valid notepad lines and known fields, with long text cut. Never limit the number of
    // lines here: a line missing from the result counts as deleted and is removed from the database.
    return (Array.isArray(blocks) ? blocks : [])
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

  const sameBlock = (a, b) => {
    // Compares two lines field by field. The database returns fields in another order than we send them.
    return a === b || [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
  };

  const longestRise = (nums) => {
    // Finds the longest run of increasing numbers, not necessarily next to each other, and returns
    // their positions in the list.
    const ends = []; // ends[n] = position where the best run of n + 1 numbers ends
    const from = [];
    nums.forEach((n, i) => {
      let lo = 0;
      let hi = ends.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (nums[ends[mid]] < n) lo = mid + 1;
        else hi = mid;
      }
      from[i] = lo ? ends[lo - 1] : -1;
      ends[lo] = i;
    });
    const out = [];
    for (let i = ends.length ? ends[ends.length - 1] : -1; i >= 0; i = from[i]) out.unshift(i);
    return out;
  };

  const diffBlocks = (beforeArr, afterArr) => {
    // Which blocks were added, removed, edited or moved between two versions of a page. A block that
    // only shifted because of changes around it is left out.
    const states = new Map();
    const b = new Map(beforeArr.map((t, i) => [t.id, { t, i }]));
    const a = new Map(afterArr.map((t, i) => [t.id, { t, i }]));
    const common = afterArr.map((t) => t.id).filter((id) => b.has(id));
    const unmoved = new Set(longestRise(common.map((id) => b.get(id).i)).map((n) => common[n]));
    for (const id of new Set([...b.keys(), ...a.keys()])) {
      const x = b.get(id);
      const y = a.get(id);
      const moved = !unmoved.has(id);
      if (x && y && !moved && sameBlock(x.t, y.t)) continue;
      states.set(id, {
        moved,
        before: x ? x.t : null, beforeIndex: x ? x.i : -1, beforePage: beforeArr,
        after: y ? y.t : null, afterIndex: y ? y.i : -1, afterPage: afterArr,
      });
    }
    return states;
  };

  const isPrivate = (head) => {
    // Tells whether lines under this heading (null = above the first heading) are hidden from visitors.
    return !head || (head.share || 'private') === 'private';
  };

  const keepUnseenPrivate = (latest, arr, pages) => {
    // Changes "arr" so that no line hidden from visitors in "latest" becomes visible to them, unless
    // the person making the change had it, with this text, on one of their "pages". The heading that
    // hid the line stays a private heading, or the one now above it stays private. Once the person has
    // the new line on screen, they can make the same change again.
    const seen = new Map(); // id -> the texts this person had for that line
    pages.forEach((page) => page.forEach((t) => {
      if (!seen.has(t.id)) seen.set(t.id, new Set());
      seen.get(t.id).add(t.html);
    }));
    const hiddenBy = new Map(); // id of an unseen private line -> the heading above it in "latest"
    let head = null;
    latest.forEach((t) => {
      if (t.type === 'h') head = t;
      else if (isPrivate(head) && !(seen.has(t.id) && seen.get(t.id).has(t.html))) hiddenBy.set(t.id, head);
    });
    if (!hiddenBy.size) return;
    head = null;
    for (let i = 0; i < arr.length; i++) {
      const t = arr[i];
      if (t.type === 'h') { head = t; continue; }
      if (isPrivate(head) || !hiddenBy.has(t.id)) continue;
      const old = hiddenBy.get(t.id);
      const at = old ? arr.findIndex((x) => x.id === old.id) : -1;
      if (old && at < 0) {
        // The heading was removed: put it back above what is left of its section.
        let first = latest.findIndex((x) => x.id === old.id) + 1;
        const rest = new Set();
        while (first < latest.length && latest[first].type !== 'h') rest.add(latest[first++].id);
        arr.splice(arr.findIndex((x) => rest.has(x.id)), 0, { ...old });
      } else if (old && arr[at].type !== 'h') {
        arr[at] = { ...old, html: arr[at].html }; // it was turned into text: keep it a heading
      } else {
        head.share = 'private';
        delete head.access;
      }
      head = null; // look again from the top; each round leaves one more private heading
      i = -1;
    }
  };

  const applyBlockStates = (latest, states, side) => {
    // Re-apply recorded block changes onto a (possibly newer) page. side: 'redo' = forwards,
    // 'undo' = back. Added and moved blocks go after the same neighbour as before; edits stay in place
    // and only touch the fields this change altered, so other people's edits to the same line survive.
    // Lines other people added stay in their own section, so a private one never becomes shared.
    const page = Array.isArray(latest) ? latest : [];
    const arr = page.map((t) => ({ ...t }));
    const pages = [...new Set([...states.values()].flatMap((st) => [st.beforePage, st.afterPage]))]; // what this change was made on
    const seen = new Set(pages.flatMap((p) => p.map((t) => t.id)));
    const placed = [];
    for (const [id, st] of states) {
      const target = side === 'undo' ? st.before : st.after;
      const base = side === 'undo' ? st.after : st.before;
      const cur = arr.findIndex((t) => t.id === id);
      if (!target) {
        if (cur >= 0) arr.splice(cur, 1);
        continue;
      }
      let next;
      if (cur < 0) {
        if (base && sameBlock(base, target)) continue; // only moved here, and deleted by someone else
        next = { ...target };
      } else {
        next = { ...arr[cur] };
        for (const k of new Set([...Object.keys(base || {}), ...Object.keys(target)])) {
          if (!same((base || {})[k], target[k])) {
            if (target[k] === undefined) delete next[k];
            else next[k] = target[k];
          }
        }
        if (!st.moved || !base) { // "no base": to be added back, but it was never really gone
          arr[cur] = next;
          continue;
        }
        arr.splice(cur, 1);
      }
      placed.push({ block: next, from: side === 'undo' ? st.beforePage : st.afterPage, index: side === 'undo' ? st.beforeIndex : st.afterIndex });
    }
    // Put added and moved blocks in, in order: each after the closest line above it that still exists.
    placed.sort((x, y) => x.index - y.index);
    for (const { block, from, index } of placed) {
      let at = 0;
      for (let i = index - 1; i >= 0 && !at; i--) at = arr.findIndex((t) => t.id === from[i].id) + 1;
      // A heading goes below lines someone else added there, so they stay in the section above it.
      if (block.type === 'h') while (at < arr.length && arr[at].type !== 'h' && !seen.has(arr[at].id)) at++;
      arr.splice(at, 0, block);
    }
    keepUnseenPrivate(page, arr, pages);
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
    if (session && record) {
      const key = coalesce ? `${pid}:notepad` : null;
      const last = undoStack[undoStack.length - 1];
      const now = Date.now();
      if (key && last && last.coalesceKey === key && now - last.time < COALESCE_MS && !redoStack.length) {
        // Keep the original "before" of each block, take the newest "after". Positions always refer to
        // the pages at the start and the end of the whole step, not to the ones in between.
        const all = last.notepad.states;
        const { beforePage } = all.values().next().value;
        for (const [id, st] of states) {
          const prev = all.get(id);
          const at = beforePage.findIndex((b) => b.id === id);
          if (prev) Object.assign(prev, { after: st.after, moved: prev.moved || st.moved });
          else all.set(id, at < 0 ? st : { ...st, beforePage, beforeIndex: at });
        }
        const place = new Map(after.map((b, i) => [b.id, i]));
        all.forEach((st) => { if (st.after) Object.assign(st, { afterPage: after, afterIndex: place.get(st.after.id) }); });
        last.time = now;
      } else {
        undoStack.push({ label, notepad: { pid, states }, coalesceKey: key, items: new Map(), projects: new Map(), time: now });
        if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
        redoStack = [];
      }
    }
    emit();
    touch(pid, { typing: true });
  };

  const applyNotepadChange = (ch, side) => {
    // Undoes or redoes a notepad edit, keeping other people's edits.
    const { pid, states } = ch.notepad;
    const p = findProject(pid);
    if (!p) return null;
    p.notepadBlocks = applyBlockStates(p.notepadBlocks || [], states, side);
    state.activeProjectId = pid;
    emit();
    touch(pid);
    return { label: ch.label, itemId: null, projectId: pid };
  };

  const refreshNotepad = (pid, blocks, rev) => {
    // A newer page from the server (polling). Local edits not yet saved are kept on top.
    const p = findProject(pid);
    if (!p || !Array.isArray(blocks) || rev == null || rev <= (p.notepadRev || 0)) return false;
    const known = session ? knownOf(session, pid) : { notepad: p.notepadBlocks || [], tried: [] };
    const pending = pendingBlocks(known, p.notepadBlocks || []);
    known.notepad = blocks;
    p.notepadRev = rev;
    p.notepadBlocks = pending(blocks);
    emit();
    return true;
  };

  const setSharedNotepad = (pid, blocks, rev) => {
    // Share link: replace the shared sections shown to a visitor. This only updates the screen;
    // visitors' edits are saved with Backend.saveSharedSection.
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
    // Deletes a project with everything in it. Edits to it that were not saved yet are not sent.
    const p = findProject(id);
    if (!p) return;
    const itemIds = Object.keys(state.items).filter((k) => state.items[k].projectId === id);
    const ch = beginChange(`delete project “${p.name}”`);
    trackProject(ch, id);
    itemIds.forEach((k) => trackItem(ch, k));
    itemIds.forEach((k) => delete state.items[k]);
    state.projects = state.projects.filter((x) => x.id !== id);
    if (state.activeProjectId === id) state.activeProjectId = state.projects[0]?.id || null;
    commitChange(ch);
    emit();
    touch(id);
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
    touch(projectId);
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
    touch(it.projectId, { typing: true });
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
    all.forEach((d) => delete state.items[d]);
    commitChange(ch);
    emit();
    touch(it.projectId);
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
    touch(it.projectId);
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
          created.push(existing);
        }
        pid = existing.id;
      });
    }
    if (created.length) {
      const ch = beginChange(`paste ${created.length} path${created.length === 1 ? '' : 's'}`);
      created.forEach((i) => ch.items.set(i.id, { before: null, after: null }));
      commitChange(ch);
      emit();
      touch(projectId);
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
    const newIds = data.items.map((i) => (idMap[i.id] = uid())); // one per item, even if ids repeat in the file
    const items = data.items.map((i, n) => ({
      id: newIds[n],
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
    // List parents before children. Items whose parents form a loop are left out.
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
    touch(p.id);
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
