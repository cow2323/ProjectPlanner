/*
 * Backend: the only file that talks to Supabase (login + database).
 * Converts between the app's camelCase objects and the database's snake_case rows.
 */
const Backend = (() => {
  const cfg = window.PP_CONFIG || {};
  const hasKeys = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && !/YOUR-/.test(cfg.supabaseUrl + cfg.supabaseAnonKey));
  const libLoaded = !!(window.supabase && window.supabase.createClient);
  const configured = hasKeys && libLoaded;
  const sb = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;

  const iso = (t) => {
    // Turns a millisecond timestamp (or now, if there is none) into the text form the database uses.
    return new Date(t || Date.now()).toISOString();
  };
  const ms = (s) => {
    // Turns a database timestamp into milliseconds; a missing one counts as now.
    return s ? Date.parse(s) : Date.now();
  };

  const rowToProject = (r) => {
    // Converts a projects row into the project object the app uses, filling in missing columns.
    return {
      id: r.id, name: r.name, shareToken: r.share_token || null,
      notes: r.notes || '', todos: Array.isArray(r.todos) ? r.todos : [],
      teamTodos: Array.isArray(r.team_todos) ? r.team_todos : [],
      teamTickMode: r.team_tick_mode === 'name' ? 'name' : 'login',
      teamRev: r.team_rev || 0,
      notepadBlocks: Array.isArray(r.notepad_blocks) ? r.notepad_blocks : [],
      notepadRev: r.notepad_rev || 0,
      createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
    };
  };

  const notepadCols = (p) => {
    // Notepad columns are only sent when they hold something, so saving keeps working on databases
    // that haven't added them yet (see backend/supabase/schema.sql).
    return {
      ...(p.notes ? { notes: p.notes } : {}),
      ...(p.todos && p.todos.length ? { todos: p.todos } : {}),
      ...(p.teamTodos && p.teamTodos.length ? { team_todos: p.teamTodos } : {}),
      ...(p.teamTickMode && p.teamTickMode !== 'login' ? { team_tick_mode: p.teamTickMode } : {}),
      ...(p.notepadBlocks && p.notepadBlocks.length ? { notepad_blocks: p.notepadBlocks } : {}),
    };
  };

  const rowToItem = (r) => {
    // Converts an items row into the file/folder object the app uses.
    return {
      id: r.id, projectId: r.project_id, parentId: r.parent_id || null, type: r.type,
      name: r.name, description: r.description || '', purpose: r.purpose || '',
      progress: r.progress || 0, icon: r.icon || null, createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
    };
  };

  const itemToRow = (i) => {
    // Converts a file/folder object into an items row.
    return {
      id: i.id, project_id: i.projectId, parent_id: i.parentId, type: i.type,
      name: i.name, description: i.description, purpose: i.purpose, progress: i.progress,
      // Only send `icon` when one was chosen, so saving still works on databases that
      // haven't added the icon column yet (see backend/supabase/schema.sql).
      ...(i.icon ? { icon: i.icon } : {}),
      created_at: iso(i.createdAt), updated_at: iso(i.updatedAt),
    };
  };

  const FIELD = {
    parentId: 'parent_id', projectId: 'project_id', shareToken: 'share_token',
    teamTodos: 'team_todos', teamTickMode: 'team_tick_mode', teamRev: 'team_rev',
    notepadBlocks: 'notepad_blocks', notepadRev: 'notepad_rev',
    createdAt: 'created_at', updatedAt: 'updated_at',
  };
  const patchToRow = (patch) => {
    // Converts a partial project or item update into column names and database timestamps.
    const row = {};
    for (const [k, v] of Object.entries(patch)) {
      const col = FIELD[k] || k;
      row[col] = col.endsWith('_at') ? iso(v) : v;
    }
    return row;
  };

  const check = ({ data, error, status }) => {
    // Unwraps a Supabase result: throws its error, otherwise returns its data. The HTTP status goes on
    // the error (0 = no reply), so Store can tell a lost connection from a rejected value.
    if (error) throw Object.assign(error, { status: error.status || status || 0 });
    return data;
  };

  const checkFound = (result, what) => {
    // Like check(), for an update that asked for the changed rows back. Changing a row that no longer
    // exists is not an error to the database, so without this the edit would be lost silently.
    const rows = check(result);
    if (!rows || !rows.length) {
      throw Object.assign(new Error(`this ${what} was deleted in another tab or on another device.`), { status: 404, code: 'PGRST116' });
    }
  };

  const selectAll = async (table) => {
    // Supabase returns at most 1000 rows per request, so page through big tables. Imported and pasted
    // items share a created_at; without the id to settle the order, pages can skip some of them.
    const page = 1000;
    let from = 0;
    const out = [];
    for (;;) {
      const rows = check(await sb.from(table).select('*').order('created_at').order('id').range(from, from + page - 1));
      out.push(...rows);
      if (rows.length < page) return out;
      from += page;
    }
  };

  const userInfo = (u) => {
    // Picks the id, email, name and avatar out of a Supabase user; null when signed out.
    if (!u) return null;
    const m = u.user_metadata || {};
    return {
      id: u.id,
      email: u.email || '',
      name: m.full_name || m.name || m.user_name || u.email || 'Account',
      avatar: m.avatar_url || m.picture || '',
    };
  };

  // Who is logged in right now: an id, null when signed out, undefined until the library has said.
  let currentUserId;
  if (sb) sb.auth.onAuthStateChange((event, session) => { currentUserId = session && session.user ? session.user.id : null; });

  return {
    configured,
    problem: !hasKeys ? 'missing-keys' : !libLoaded ? 'library-not-loaded' : null,

    /* ----- auth ----- */

    googleClientId: cfg.googleClientId || null, // null: Google's own button can't be used, so use signIn('google')

    onAuthChange(fn) {
      // Calls fn(event, user) on load (INITIAL_SESSION) and whenever the user signs in or out.
      sb.auth.onAuthStateChange((event, session) => {
        // Supabase advises not to call other Supabase methods synchronously inside this callback.
        setTimeout(() => fn(event, userInfo(session && session.user)), 0);
      });
    },

    userId() {
      // Returns the current user's id. Store checks it before each request, so it changes at once,
      // before onAuthChange listeners hear about it.
      return currentUserId;
    },

    async signIn(provider) {
      // Starts login with "google" or "github". The browser leaves the page and comes back to the same address.
      check(await sb.auth.signInWithOAuth({
        provider,
        options: { redirectTo: location.origin + location.pathname + location.search },
      }));
    },

    async signInWithGoogle(token, nonce) {
      // Finishes a login made with Google's own button, without leaving the page; onAuthChange then reports
      // the user. Google was given the SHA-256 hash of "nonce", so a stolen token can't be used elsewhere.
      check(await sb.auth.signInWithIdToken({ provider: 'google', token, nonce }));
    },

    async signOut() {
      // Ends the current login session.
      check(await sb.auth.signOut());
    },

    /* ----- data ----- */

    async fetchAll() {
      // Loads all of the signed-in user's projects and items, and says whose they are.
      const userId = currentUserId;
      const [projects, items] = await Promise.all([selectAll('projects'), selectAll('items')]);
      return { projects: projects.map(rowToProject), items: items.map(rowToItem), userId };
    },

    async fetchShared(token) {
      // Loads the project behind a share link, or null if the link is dead.
      const data = check(await sb.rpc('get_shared_project', { token }));
      if (!data) return null;
      const project = rowToProject(data.project);
      project.sharedNotepad = Array.isArray(data.project.notepad) ? data.project.notepad : [];
      return { project, items: (data.items || []).map(rowToItem) };
    },

    async insertProject(p, ownerId) {
      // Saves a new project, or one brought back by undo, which keeps counting notepad revisions from
      // p.notepadRev. Naming the owner makes the database refuse it if someone else has logged in meanwhile.
      check(await sb.from('projects').insert({
        id: p.id, name: p.name, ...(ownerId ? { owner_id: ownerId } : {}),
        ...(p.shareToken ? { share_token: p.shareToken } : {}), ...notepadCols(p),
        ...(p.notepadRev ? { notepad_rev: p.notepadRev } : {}), created_at: iso(p.createdAt), updated_at: iso(p.updatedAt),
      }));
    },

    async mutateNotepad(projectId, fn) {
      // Change the owner's notepad without overwriting visitors' edits: read the latest page and its
      // revision, apply `fn`, and save only if nobody saved in between (otherwise retry).
      for (let attempt = 0; attempt < 6; attempt++) {
        const cur = check(await sb.from('projects').select('notepad_blocks, notepad_rev').eq('id', projectId).single());
        const next = fn(Array.isArray(cur.notepad_blocks) ? cur.notepad_blocks : []);
        const rev = (cur.notepad_rev || 0) + 1;
        const saved = check(await sb.from('projects')
          .update({ notepad_blocks: next, notepad_rev: rev })
          .eq('id', projectId).eq('notepad_rev', cur.notepad_rev || 0)
          .select('notepad_rev'));
        if (saved && saved.length) return { blocks: next, rev };
      }
      throw new Error('The notepad is busy (someone else is editing). Please try again.');
    },

    async fetchNotepad(projectId) {
      // Loads the latest notepad and its revision number.
      const r = check(await sb.from('projects').select('notepad_blocks, notepad_rev').eq('id', projectId).single());
      return { blocks: Array.isArray(r.notepad_blocks) ? r.notepad_blocks : [], rev: r.notepad_rev || 0 };
    },

    async saveSharedSection(token, sectionId, blocks, baseRev, name) {
      // A visitor saving one shared section through the share link. The database checks the
      // section's rules (shared, can edit, login or name) and rejects stale revisions with 'conflict'.
      const { data, error, status } = await sb.rpc('save_shared_section', {
        token, section_id: sectionId, new_blocks: blocks, base_rev: baseRev, editor_name: name || null,
      });
      if (error) {
        const err = Object.assign(new Error(error.message), { code: error.code || '', status: error.status || status || 0 }); // status 0 = no reply
        err.conflict = /conflict/i.test(error.message);
        throw err;
      }
      return { blocks: Array.isArray(data.notepad) ? data.notepad : [], rev: data.rev || 0 };
    },

    async updateProject(id, patch) {
      // Saves changed fields of one project. Rejects if the project is gone.
      checkFound(await sb.from('projects').update(patchToRow(patch)).eq('id', id).select('id'), 'project');
    },

    async deleteProject(id) {
      // Deletes a project. The database deletes its items with it.
      check(await sb.from('projects').delete().eq('id', id));
    },

    async insertItems(items) {
      // Items must be ordered parents-first.
      if (!items.length) return;
      for (let i = 0; i < items.length; i += 500) {
        check(await sb.from('items').insert(items.slice(i, i + 500).map(itemToRow)));
      }
    },

    async upsertItems(items) {
      // Creates items or overwrites them, used when an earlier insert may already have arrived. Must be
      // ordered parents-first. Always sends the icon, so one that was cleared since is cleared here too.
      for (let i = 0; i < items.length; i += 500) {
        check(await sb.from('items').upsert(items.slice(i, i + 500).map((it) => ({ ...itemToRow(it), icon: it.icon || null }))));
      }
    },

    async updateItem(id, patch) {
      // Saves changed fields of one item. Rejects if the item is gone.
      checkFound(await sb.from('items').update(patchToRow(patch)).eq('id', id).select('id'), 'item');
    },

    async deleteItems(ids) {
      // Deleting a folder also deletes its contents (ON DELETE CASCADE).
      if (!ids.length) return;
      check(await sb.from('items').delete().in('id', ids));
    },
  };
})();
