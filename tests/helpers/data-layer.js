// Loads backend/js/ into an isolated context with the fake Supabase. Timers run 50x faster.
import vm from 'node:vm';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import { read, TESTS } from './project.js';

const SPEED = 50;

export const loadDataLayer = (seed = {}, { config = true, library = true, storage = {} } = {}) => {
  // Loads Backend and Store with a fake database. Options can leave out the config or library, or pre-fill storage.
  const store = new Map(Object.entries(storage));
  const localStorage = {
    getItem: (k) => {
      // Reads a stored value, or null.
      return store.has(k) ? store.get(k) : null;
    },
    setItem: (k, v) => {
      // Stores a value as text, like a browser does.
      return store.set(k, String(v));
    },
    removeItem: (k) => {
      // Deletes a stored value.
      return store.delete(k);
    },
  };
  const ctx = {
    console: { ...console, error() {} }, // failed saves are logged on purpose in some tests
    setTimeout: (fn, ms = 0, ...a) => {
      // Runs timers faster than real time, so saving delays do not slow the tests.
      return setTimeout(fn, ms / SPEED, ...a);
    },
    clearTimeout, setInterval, clearInterval, queueMicrotask,
    crypto: webcrypto, localStorage, sessionStorage: localStorage,
    location: { origin: 'http://localhost:5173', pathname: '/', search: '' },
    addEventListener() {}, removeEventListener() {},
    __seed: seed,
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  const run = (code, filename) => {
    // Runs code inside the isolated context.
    return vm.runInContext(code, ctx, { filename });
  };
  if (library) run(fs.readFileSync(path.join(TESTS, 'helpers/fake-supabase.js'), 'utf8'), 'fake-supabase.js');
  ctx.PP_CONFIG = config ? { supabaseUrl: 'https://test.invalid', supabaseAnonKey: 'test-key' } : {};
  for (const f of ['backend/js/backend.js', 'backend/js/store.js']) run(read(f), f);

  const Backend = run('Backend');
  const Store = run('Store');
  return {
    Backend, Store, localStorage, fake: ctx.fake,
    async open() {
      // Load everything from the fake database as a signed-in owner.
      Store.reset(await Backend.fetchAll(), { writable: true });
    },
    saved: () => {
      // Sends queued edits and waits until every save has finished.
      return Store.whenSaved(200000);
    },
  };
};

export const eventually = async (check, ms = 1500) => {
  // Wait until check() is truthy; returns false if it never is.
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return !!(await check());
};
