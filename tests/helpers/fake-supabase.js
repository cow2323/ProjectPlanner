/*
 * An in-memory stand-in for the Supabase library, so tests never touch the real project.
 * Plain script: runs in Node (inside a vm) and in the browser. Sets window.supabase and window.fake.
 *
 *   fake.tables                  the "database" rows (snake_case)
 *   fake.log                     every request, as { op: 'items.update', body, filters }
 *   fake.fail(op, times, error)  make the next `times` requests of that kind fail. Without "error" there is
 *                                no reply (status 0); or give { message, code, status } for a refusal
 *   fake.loseReply(op, times)    carry the next requests out, but lose the replies
 *   fake.hold(op)                keep back the reply to the next request, until fake.release(op)
 *   fake.before(op, fn)          run fn once, just before the next request of that kind
 *   fake.setUser(user)           sign in (or out, with null)
 *   fake.googleUser              who a login with a Google token signs in
 *
 * Seed { showEmails: true } leaves out the masking of names, like a database without the 2026-12-24 migration.
 *
 * Of row level security it only models that a project with an owner_id is loaded by nobody else;
 * tests/backend/database.test.js checks the real rules on Postgres, and shared-names.test.js checks
 * that the two share-link functions below behave like the real ones.
 */
(() => {
  const seed = window.__seed || {};
  const copy = (v) => {
    // Deep-copies plain data, as sending it over the network would.
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  };
  const received = (v) => {
    // Deep-copies a reply with object keys in the order Postgres gives jsonb: short names first.
    if (Array.isArray(v)) return v.map(received);
    if (!v || typeof v !== 'object') return v;
    const keys = Object.keys(v).filter((k) => v[k] !== undefined);
    keys.sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
    return Object.fromEntries(keys.map((k) => [k, received(v[k])]));
  };
  const failures = [];
  const lost = [];
  const held = [];
  const hooks = [];
  const authListeners = [];
  const NO_REPLY = { message: 'simulated network failure', code: '', status: 0 };
  const now = () => {
    // Returns the current time as the database would write it.
    return new Date().toISOString();
  };
  const defaults = {
    projects: () => {
      // Returns the default column values of a project.
      return {
        share_token: null, notes: '', todos: [], team_todos: [], team_rev: 0, team_tick_mode: 'login',
        notepad_blocks: [], notepad_rev: 0, created_at: now(), updated_at: now(),
      };
    },
    items: () => {
      // Returns the default column values of an item.
      return { parent_id: null, description: '', purpose: '', progress: 0, icon: null, created_at: now(), updated_at: now() };
    },
  };

  const fake = {
    googleUser: { id: 'g1', email: 'gia@example.com', user_metadata: { full_name: 'Gia' } },
    tables: { projects: [], items: [] },
    log: [],
    user: seed.user || null,
    fail(op, times = 1, error = {}) {
      // Makes the next "times" requests of this kind fail without being carried out.
      failures.push({ op, times, error: { ...NO_REPLY, ...error } });
    },
    loseReply(op, times = 1) {
      // Carries out the next "times" requests of this kind, but the app hears nothing back.
      lost.push({ op, times });
    },
    hold(op) {
      // Keeps back the reply to the next request of this kind until release(op).
      const h = { op, taken: false };
      h.opened = new Promise((r) => { h.open = r; });
      held.push(h);
    },
    release(op) {
      // Delivers the replies kept back by hold(op).
      held.filter((h) => h.op === op).forEach((h) => h.open());
    },
    before(op, fn) {
      // Runs a function once, just before the next request of this kind.
      hooks.push({ op, fn });
    },
    count: (op) => {
      // Counts the requests of one kind so far.
      return fake.log.filter((r) => r.op === op).length;
    },
    project: (id) => {
      // Finds a project row by id.
      return fake.tables.projects.find((p) => p.id === id);
    },
    item: (id) => {
      // Finds an item row by id.
      return fake.tables.items.find((i) => i.id === id);
    },
    setUser(user) {
      // Signs a user in, or out with null, and tells the app.
      fake.user = user;
      authListeners.forEach((fn) => fn(user ? 'SIGNED_IN' : 'SIGNED_OUT', user ? { user } : null));
    },
  };
  for (const t of ['projects', 'items']) {
    fake.tables[t] = (seed[t] || []).map((r) => ({ ...defaults[t](), ...copy(r) }));
  }
  (seed.fail || []).forEach((f) => fake.fail(...f));

  const take = (list, op) => {
    // Uses up one planned failure or lost reply for this kind of request, if there is one.
    const f = list.find((x) => x.op === op && x.times > 0);
    if (f) f.times--;
    return f || null;
  };

  const refused = (message, code, status) => {
    // Builds the result of a request that was turned down.
    return { data: null, error: { message, code }, status };
  };

  const request = async (op, body, filters, act) => {
    // Handles one request: logs it, runs any hook, carries it out and returns the reply the app gets.
    fake.log.push({ op, body: copy(body), filters });
    const h = hooks.findIndex((x) => x.op === op);
    if (h >= 0) hooks.splice(h, 1)[0].fn();
    const f = take(failures, op);
    let result = f ? refused(f.error.message, f.error.code, f.error.status) : act();
    if (!f && take(lost, op)) result = refused(NO_REPLY.message, NO_REPLY.code, NO_REPLY.status);
    const reply = { status: 200, ...result, data: received(result.data) };
    const gate = held.find((x) => x.op === op && !x.taken);
    if (gate) {
      gate.taken = true;
      await gate.opened;
    }
    return reply;
  };

  const removeItems = (ids) => {
    // Deletes items and everything inside them, like the database does.
    const gone = new Set(ids);
    let grew = true;
    while (grew) {
      grew = false;
      for (const i of fake.tables.items) if (!gone.has(i.id) && gone.has(i.parent_id)) { gone.add(i.id); grew = true; }
    }
    fake.tables.items = fake.tables.items.filter((i) => !gone.has(i.id));
  };

  const write = (table, rows, upsert) => {
    // Inserts or updates rows. Returns a refusal for duplicates and missing parents, else null.
    for (const row of rows) {
      const at = fake.tables[table].findIndex((r) => r.id === row.id);
      if (at >= 0 && !upsert) return refused(`duplicate key value violates unique constraint "${table}_pkey"`, '23505', 409);
      if (table === 'items') {
        if (!fake.project(row.project_id)) return refused('new row violates row-level security policy for table "items"', '42501', 403);
        if (row.parent_id && !fake.item(row.parent_id)) return refused('insert or update on table "items" violates foreign key constraint', '23503', 409);
      }
      if (at >= 0) Object.assign(fake.tables[table][at], copy(row));
      else fake.tables[table].push({ ...defaults[table](), ...copy(row) });
    }
    return null;
  };

  const mayRead = (table, row) => {
    // Tells whether the current user may use a row. Projects without an owner_id are open to all.
    const p = table === 'projects' ? row : fake.project(row.project_id);
    return !p || !p.owner_id || p.owner_id === (fake.user && fake.user.id);
  };

  class Query {
    constructor(table) {
      // Starts a request for one table; the methods below add to it.
      this.table = table; this.action = 'select'; this.filters = []; this.sort = []; this.window = null; this.one = false; this.returning = false;
    }
    select() {
      // Reads rows, or after a write asks for the changed rows back.
      if (this.action !== 'select') this.returning = true;
      return this;
    }
    insert(body) {
      // Makes this an insert.
      this.action = 'insert'; this.body = body; return this;
    }
    upsert(body) {
      // Makes this an insert that may overwrite.
      this.action = 'upsert'; this.body = body; return this;
    }
    update(body) {
      // Makes this an update.
      this.action = 'update'; this.body = body; return this;
    }
    delete() {
      // Makes this a delete.
      this.action = 'delete'; return this;
    }
    eq(col, val) {
      // Keeps only rows where the column has this value.
      this.filters.push([col, [val]]); return this;
    }
    in(col, vals) {
      // Keeps only rows where the column has one of these values.
      this.filters.push([col, vals]); return this;
    }
    order(col) {
      // Sorts by a column. Call again for a column that settles ties.
      this.sort.push(col); return this;
    }
    range(from, to) {
      // Returns only rows "from" to "to", both included.
      this.window = [from, to]; return this;
    }
    single() {
      // Expects exactly one row.
      this.one = true; return this;
    }
    sorted(rows) {
      // Sorts rows by the requested columns. Rows that tie have no fixed order in a database, so later
      // pages get them in another order than the first page.
      const out = this.window && this.window[0] > 0 ? [...rows].reverse() : [...rows];
      return out.sort((a, b) => {
        const col = this.sort.find((c) => a[c] !== b[c]);
        return col === undefined ? 0 : a[col] < b[col] ? -1 : 1;
      });
    }
    act() {
      // Carries out the request on the in-memory tables.
      const hit = fake.tables[this.table].filter((r) => mayRead(this.table, r) && this.filters.every(([c, vs]) => vs.includes(r[c])));
      if (this.action === 'select') {
        let rows = this.sorted(hit);
        rows = this.window ? rows.slice(this.window[0], this.window[1] + 1) : rows.slice(0, 1000);
        if (this.one) return rows.length === 1 ? { data: rows[0], error: null } : refused('JSON object requested, multiple (or no) rows returned', 'PGRST116', 406);
        return { data: rows, error: null };
      }
      if (this.action === 'insert' || this.action === 'upsert') {
        return write(this.table, [].concat(this.body), this.action === 'upsert') || { data: null, error: null, status: 201 };
      }
      if (this.action === 'update') hit.forEach((r) => Object.assign(r, copy(this.body)));
      if (this.action === 'delete') {
        const ids = hit.map((r) => r.id);
        if (this.table === 'items') removeItems(ids);
        else {
          fake.tables.projects = fake.tables.projects.filter((p) => !ids.includes(p.id));
          fake.tables.items = fake.tables.items.filter((i) => !ids.includes(i.project_id));
        }
      }
      return { data: this.returning ? hit : null, error: null };
    }
    then(ok, bad) {
      // Sends the request when it is awaited, after a short delay like a real one.
      return new Promise((r) => setTimeout(r, 1))
        .then(() => request(`${this.table}.${this.action}`, this.body, this.filters, () => this.act())).then(ok, bad);
    }
  }

  const isEmail = (name) => {
    // Tells whether a name looks like an email address, by the same rule as the database.
    return /\S@\S/.test(name || '');
  };

  const sharedPart = (blocks) => {
    // Keeps only the notepad sections that share-link visitors may see, with emails as names masked.
    let on = false;
    return blocks.filter((b) => { if (b.type === 'h') on = b.share === 'anyone' || b.share === 'link'; return on; })
      .map((b) => (seed.showEmails ? b : {
        ...b,
        ...(isEmail(b.editedBy) ? { editedBy: 'Someone' } : {}),
        ...(isEmail(b.doneBy) ? { doneBy: 'Someone' } : {}),
      }));
  };

  const no = (message) => {
    // Builds the refusal for "raise exception" in a database function.
    return refused(message, 'P0001', 400);
  };

  const rpcs = {
    get_shared_project({ token }) {
      // Stands in for the database function that loads a shared project.
      const p = fake.tables.projects.find((x) => x.share_token === token);
      if (!p) return { data: null, error: null };
      return { data: {
        project: { id: p.id, name: p.name, created_at: p.created_at, updated_at: p.updated_at, notepad: sharedPart(p.notepad_blocks), notepad_rev: p.notepad_rev },
        items: fake.tables.items.filter((i) => i.project_id === p.id),
      }, error: null };
    },
    save_shared_section({ token, section_id, new_blocks, base_rev, editor_name }) {
      // Stands in for the database function that saves a visitor's section, with the same checks.
      const p = fake.tables.projects.find((x) => x.share_token === token);
      if (!p) return no('This link no longer works.');
      if (p.notepad_rev !== base_rev) return no('conflict: someone saved first');
      const at = p.notepad_blocks.findIndex((b) => b.id === section_id && b.type === 'h');
      const head = p.notepad_blocks[at];
      if (!head) return no('That section no longer exists.');
      if (head.share !== 'anyone' && head.share !== 'link') return no("That section isn't shared.");
      if ((head.access || 'edit') !== 'edit') return no('You can only view this section.');
      let who;
      if (head.share === 'link') {
        if (!fake.user) return no('Log in to edit this section.');
        const m = fake.user.user_metadata || {};
        const name = [m.full_name, m.name, m.user_name].find((n) => n && n.trim() && !isEmail(n));
        who = name ? name.trim().slice(0, 60) : 'Someone';
      } else {
        who = (editor_name || '').trim().slice(0, 60);
        if (!who) return no('Type your name to edit this section.');
      }
      if (!Array.isArray(new_blocks) || new_blocks.length > 300) return no('That section is too long.');
      let end = at + 1;
      while (end < p.notepad_blocks.length && p.notepad_blocks[end].type !== 'h') end++;
      const old = new Map(p.notepad_blocks.slice(at + 1, end).map((b) => [b.id, b]));
      const used = new Set([...p.notepad_blocks.slice(0, at + 1), ...p.notepad_blocks.slice(end)].map((b) => b.id));
      const lines = [];
      for (const b of copy(new_blocks)) {
        if (!['p', 'bullet', 'todo'].includes(b && b.type)) return no('Only text, lists and to-dos can be added to a shared section.');
        const id = String(b.id || '').slice(0, 64);
        if (!id || used.has(id)) return no('Invalid line.');
        used.add(id);
        const line = { id, type: b.type, html: String(b.html || '').slice(0, 4000) };
        if (b.type === 'todo') {
          line.done = b.done === true;
          const was = old.get(id);
          if (line.done && was && was.done === true) {
            if (was.doneBy) line.doneBy = was.doneBy;
            if (was.doneAt) line.doneAt = was.doneAt;
          } else if (line.done) Object.assign(line, { doneBy: who, doneAt: now() });
        }
        lines.push(line);
      }
      p.notepad_blocks = [...p.notepad_blocks.slice(0, at), { ...head, editedBy: who, editedAt: now() }, ...lines, ...p.notepad_blocks.slice(end)];
      p.notepad_rev++;
      return { data: { notepad: sharedPart(p.notepad_blocks), rev: p.notepad_rev }, error: null };
    },
  };

  window.fake = fake;
  window.supabase = {
    createClient: () => {
      // Builds the fake Supabase client.
      return {
        auth: {
          onAuthStateChange(fn) {
            // Registers a login listener and reports the current user to it.
            authListeners.push(fn);
            setTimeout(() => fn('INITIAL_SESSION', fake.user ? { user: fake.user } : null), 0);
          },
          async signInWithOAuth(args) {
            // Records a login attempt; it never leaves the page.
            fake.log.push({ op: 'auth.signIn', body: copy(args) });
            return request('auth.signInResult', undefined, undefined, () => ({ data: {}, error: null }));
          },
          async signInWithIdToken(args) {
            // Records a login with a Google token and signs in fake.googleUser, unless a failure was requested.
            fake.log.push({ op: 'auth.signInWithIdToken', body: copy(args) });
            const { error } = await request('auth.tokenResult', undefined, undefined, () => ({ data: {}, error: null }));
            if (!error) fake.setUser(fake.googleUser);
            return { data: {}, error };
          },
          async signOut() {
            // Signs the user out, unless a failure was requested.
            const { error } = await request('auth.signOut', undefined, undefined, () => ({ data: null, error: null }));
            if (!error) fake.setUser(null);
            return { error };
          },
        },
        from: (table) => {
          // Starts a request for a table.
          return new Query(table);
        },
        rpc: (name, args) => {
          // Calls a stand-in database function.
          return request(`rpc.${name}`, args, undefined, () => rpcs[name](args));
        },
      };
    },
  };
})();
