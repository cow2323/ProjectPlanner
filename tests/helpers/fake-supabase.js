/*
 * An in-memory stand-in for the Supabase library, so tests never touch the real project.
 * Plain script: runs in Node (inside a vm) and in the browser. Sets window.supabase and window.fake.
 *
 *   fake.tables            the "database" rows (snake_case)
 *   fake.log               every request, as { op: 'items.update', body, filters }
 *   fake.fail(op, times)   make the next `times` requests of that kind fail
 *   fake.before(op, fn)    run fn once, just before the next request of that kind
 *   fake.setUser(user)     sign in (or out, with null)
 *
 * It does not model row level security; tests/backend/database.test.js checks that on real Postgres.
 */
(() => {
  const seed = window.__seed || {};
  const copy = (v) => {
    // Deep-copies plain data, as sending it over the network would.
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  };
  const failures = [];
  const hooks = [];
  const authListeners = [];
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
    tables: { projects: [], items: [] },
    log: [],
    user: seed.user || null,
    fail(op, times = 1) {
      // Makes the next "times" requests of this kind fail.
      failures.push({ op, times });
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
  (seed.fail || []).forEach(([op, times]) => fake.fail(op, times));

  const arrive = (op, body, filters) => {
    // Log a request, run any hook, and return an error if this request should fail.
    fake.log.push({ op, body: copy(body), filters });
    const h = hooks.findIndex((x) => x.op === op);
    if (h >= 0) hooks.splice(h, 1)[0].fn();
    const f = failures.find((x) => x.op === op && x.times > 0);
    if (!f) return null;
    f.times--;
    return { message: 'simulated network failure' };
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
    // Inserts or updates rows. Returns an error for duplicates and missing parents, else null.
    for (const row of rows) {
      const at = fake.tables[table].findIndex((r) => r.id === row.id);
      if (at >= 0 && !upsert) return { message: `duplicate key in ${table}` };
      if (table === 'items') {
        if (!fake.project(row.project_id)) return { message: 'row violates row-level security policy (no such project)' };
        if (row.parent_id && !fake.item(row.parent_id)) return { message: 'foreign key violation (no such parent)' };
      }
      if (at >= 0) Object.assign(fake.tables[table][at], copy(row));
      else fake.tables[table].push({ ...defaults[table](), ...copy(row) });
    }
    return null;
  };

  class Query {
    constructor(table) {
      // Starts a request for one table; the methods below add to it.
      this.table = table; this.action = 'select'; this.filters = []; this.window = null; this.one = false; this.returning = false;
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
      // Sorts by a column.
      this.sort = col; return this;
    }
    range(from, to) {
      // Returns only rows "from" to "to", both included.
      this.window = [from, to]; return this;
    }
    single() {
      // Expects exactly one row.
      this.one = true; return this;
    }
    run() {
      // Carries out the request on the in-memory tables.
      const error = arrive(`${this.table}.${this.action}`, this.body, this.filters);
      if (error) return { data: null, error };
      const hit = () => {
        // Finds the rows that match the filters.
        return fake.tables[this.table].filter((r) => this.filters.every(([c, vs]) => vs.includes(r[c])));
      };
      if (this.action === 'select') {
        let rows = hit();
        if (this.sort) rows = [...rows].sort((a, b) => (a[this.sort] < b[this.sort] ? -1 : a[this.sort] > b[this.sort] ? 1 : 0));
        rows = this.window ? rows.slice(this.window[0], this.window[1] + 1) : rows.slice(0, 1000);
        if (this.one) return rows.length === 1 ? { data: copy(rows[0]), error: null } : { data: null, error: { message: 'no rows' } };
        return { data: copy(rows), error: null };
      }
      if (this.action === 'insert' || this.action === 'upsert') {
        const err = write(this.table, [].concat(this.body), this.action === 'upsert');
        return { data: null, error: err };
      }
      const rows = hit();
      if (this.action === 'update') rows.forEach((r) => Object.assign(r, copy(this.body)));
      if (this.action === 'delete') {
        const ids = rows.map((r) => r.id);
        if (this.table === 'items') removeItems(ids);
        else {
          fake.tables.projects = fake.tables.projects.filter((p) => !ids.includes(p.id));
          fake.tables.items = fake.tables.items.filter((i) => !ids.includes(i.project_id));
        }
      }
      return { data: this.returning ? copy(rows) : null, error: null };
    }
    then(ok, bad) {
      // Sends the request when it is awaited, after a short delay like a real one.
      return new Promise((r) => setTimeout(r, 1)).then(() => this.run()).then(ok, bad);
    }
  }

  const sharedPart = (blocks) => {
    // Keeps only the notepad sections that share-link visitors may see.
    let on = false;
    return blocks.filter((b) => { if (b.type === 'h') on = b.share === 'anyone' || b.share === 'link'; return on; });
  };

  const rpcs = {
    get_shared_project({ token }) {
      // Stands in for the database function that loads a shared project.
      const p = fake.tables.projects.find((x) => x.share_token === token);
      if (!p) return { data: null, error: null };
      return { data: copy({
        project: { id: p.id, name: p.name, created_at: p.created_at, updated_at: p.updated_at, notepad: sharedPart(p.notepad_blocks), notepad_rev: p.notepad_rev },
        items: fake.tables.items.filter((i) => i.project_id === p.id),
      }), error: null };
    },
    save_shared_section({ token, section_id, new_blocks, base_rev, editor_name }) {
      // Stands in for the database function that saves a visitor's section. It does not check permissions.
      const p = fake.tables.projects.find((x) => x.share_token === token);
      if (!p) return { data: null, error: { message: 'This link no longer works.' } };
      if (p.notepad_rev !== base_rev) return { data: null, error: { message: 'conflict: someone saved first' } };
      const at = p.notepad_blocks.findIndex((b) => b.id === section_id);
      let end = at + 1;
      while (end < p.notepad_blocks.length && p.notepad_blocks[end].type !== 'h') end++;
      const who = editor_name || (fake.user && fake.user.email);
      const head = { ...p.notepad_blocks[at], editedBy: who, editedAt: now() };
      p.notepad_blocks = [...p.notepad_blocks.slice(0, at), head, ...copy(new_blocks), ...p.notepad_blocks.slice(end)];
      p.notepad_rev++;
      return { data: copy({ notepad: sharedPart(p.notepad_blocks), rev: p.notepad_rev }), error: null };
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
            fake.log.push({ op: 'auth.signIn', body: copy(args) }); return { data: {}, error: arrive('auth.signInResult') };
          },
          async signOut() {
            // Signs the user out, unless a failure was requested.
            const error = arrive('auth.signOut'); if (!error) fake.setUser(null); return { error };
          },
        },
        from: (table) => {
          // Starts a request for a table.
          return new Query(table);
        },
        rpc: async (name, args) => {
          // Calls a stand-in database function.
          const error = arrive(`rpc.${name}`, args);
          return error ? { data: null, error } : rpcs[name](args);
        },
      };
    },
  };
})();
