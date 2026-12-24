// The share-link functions in the database: which names visitors see, which lines are refused, and
// whether the migrations end up the same as schema.sql. Runs on a throwaway local Postgres.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { hasPostgres, startPostgres, lit } from '../helpers/postgres.js';
import { loadDataLayer } from '../helpers/data-layer.js';
import { plain, read } from '../helpers/project.js';

const id = (end) => {
  // Builds a uuid from its last characters.
  return `00000000-0000-4000-8000-${end.padStart(12, '0')}`;
};
const PROJECT = id('f1');
const TOKEN = id('c1');
const USERS = {
  named: { id: id('a1'), email: 'ana@example.com', user_metadata: { full_name: 'Ana' } },
  none: { id: id('a2'), email: 'ben@example.com', user_metadata: {} },
  blank: { id: id('a3'), email: 'cy@example.com', user_metadata: { full_name: '  ', name: '' } },
  email: { id: id('a4'), email: 'dee@example.com', user_metadata: { full_name: 'dee@example.com', name: 'dee@example.com' } },
  nick: { id: id('a5'), email: 'eli@example.com', user_metadata: { full_name: ' ', name: 'eli@example.com', user_name: 'eli' } },
  spaces: { id: id('a7'), email: 'gus@example.com', user_metadata: { full_name: ' Gus ' } },
  long: { id: id('a6'), email: 'fay@example.com', user_metadata: { full_name: 'x'.repeat(500) } },
};
const NOTEPAD = [
  { id: 'top', type: 'todo', html: 'PRIVATE', done: true, doneBy: 'top@example.com' },
  { id: 'any', type: 'h', html: 'Anyone', share: 'anyone', access: 'edit', editedBy: 'old@example.com', editedAt: '2026-01-01T10:00:00Z' },
  { id: 'a', type: 'todo', html: 'write to me@example.com', done: true, doneBy: 'ticker@example.com', doneAt: '2026-01-02T10:00:00Z' },
  { id: 'b', type: 'todo', html: 'b', done: true, doneBy: 'Ben @ work', doneAt: '2026-01-03T10:00:00Z' },
  { id: 'c', type: 'todo', html: 'c', done: false },
  { id: 'link', type: 'h', html: 'Members', share: 'link', access: 'edit', editedBy: 'other@example.com' },
  { id: 'd', type: 'todo', html: 'd', done: false },
  { id: 'y'.repeat(64), type: 'p', html: 'long id' },
  { id: 'view', type: 'h', html: 'Look', share: 'anyone', access: 'view' },
  { id: 'priv', type: 'h', html: 'PRIVATE', share: 'private', editedBy: 'priv@example.com' },
  { id: 'priv1', type: 'p', html: 'PRIVATE' },
];
const get = (blocks, key) => {
  // Finds a line by id.
  return blocks.find((b) => b.id === key);
};

describe('names and lines from share links', { skip: hasPostgres ? false : 'Postgres is not installed' }, () => {
  let db;
  before(() => {
    db = startPostgres();
    db.psql(read('backend/supabase/schema.sql'));
    db.psql(`insert into auth.users values ${Object.values(USERS).map((u) => `(${lit(u.id)}, ${lit(u.email)}, ${lit(u.user_metadata)})`).join(', ')}`);
    db.psql(`insert into projects (id, name, share_token, owner_id) values (${lit(PROJECT)}, 'P', ${lit(TOKEN)}, ${lit(USERS.named.id)})`);
  });
  after(() => db && db.stop());
  beforeEach(() => db.psql(`update projects set notepad_blocks = ${lit(NOTEPAD)}, notepad_rev = 1`));

  const load = () => {
    // Loads the shared notepad as a logged-out visitor.
    return JSON.parse(db.as(null, `select get_shared_project(${lit(TOKEN)})`)).project.notepad;
  };
  const save = (user, section, blocks, name = null) => {
    // Saves a shared section as this user (null = logged out) and returns the reply.
    return JSON.parse(db.as(user && user.id,
      `select save_shared_section(${lit(TOKEN)}, ${lit(section)}, ${blocks === null ? 'null' : lit(blocks)}, 1, ${name === null ? 'null' : lit(name)})`));
  };
  const stored = () => {
    // Reads the notepad straight from the table.
    return JSON.parse(db.psql('select notepad_blocks from projects'));
  };
  const tick = [{ id: 'd', type: 'todo', html: 'd', done: true }];

  test("a logged-in visitor's edits carry their account name, never their email", () => {
    for (const [who, expected] of [['named', 'Ana'], ['none', 'Someone'], ['blank', 'Someone'], ['email', 'Someone'], ['nick', 'eli'], ['spaces', 'Gus'], ['long', 'x'.repeat(60)]]) {
      db.psql(`update projects set notepad_blocks = ${lit(NOTEPAD)}, notepad_rev = 1`);
      save(USERS[who], 'link', tick, 'typed name');
      assert.equal(get(stored(), 'link').editedBy, expected, who);
      assert.equal(get(stored(), 'd').doneBy, expected, who);
    }
  });

  test('loading a share link shows stored emails as "Someone" and leaves everything else alone', () => {
    const shown = load();
    assert.deepEqual(shown.map((b) => b.id), ['any', 'a', 'b', 'c', 'link', 'd', 'y'.repeat(64), 'view']);
    assert.doesNotMatch(JSON.stringify(shown), /PRIVATE|(old|ticker|other|top|priv)@/);
    const expected = NOTEPAD.slice(1, 9).map((b) => ({ ...b }));
    get(expected, 'any').editedBy = 'Someone'; // the time of the edit stays
    get(expected, 'a').doneBy = 'Someone';
    get(expected, 'link').editedBy = 'Someone';
    assert.deepEqual(shown, expected);
    assert.deepEqual(stored(), NOTEPAD, 'the stored notepad must not change');
  });

  test("a visitor's save shows no emails either, and keeps the stored name on an existing tick", () => {
    const section = load().filter((b) => ['a', 'b', 'c'].includes(b.id)); // as a visitor has it, with "Someone"
    get(section, 'c').done = true;
    const reply = save(null, 'any', section, 'Vi').notepad;
    assert.doesNotMatch(JSON.stringify(reply), /PRIVATE|(old|ticker|other|top|priv)@/);
    assert.deepEqual(['a', 'b', 'c'].map((key) => get(reply, key).doneBy), ['Someone', 'Ben @ work', 'Vi']);
    assert.equal(get(reply, 'link').editedBy, 'Someone');
    const now = stored();
    assert.deepEqual(['a', 'b', 'c'].map((key) => get(now, key).doneBy), ['ticker@example.com', 'Ben @ work', 'Vi']);
    assert.equal(get(now, 'a').doneAt, '2026-01-02T10:00:00Z');
    assert.equal(get(now, 'any').editedBy, 'Vi');
    for (const key of ['top', 'link', 'priv', 'priv1']) assert.deepEqual(get(now, key), get(NOTEPAD, key));
  });

  test('line ids that are the same once cut to 64 characters are refused, and so is an empty request', () => {
    const p = (key) => ({ id: key, type: 'p', html: key });
    assert.throws(() => save(null, 'any', [p('y'.repeat(65))], 'Vi'), /Invalid line/, 'same as a line in another section');
    assert.throws(() => save(null, 'any', [p('z'.repeat(65)), p('z'.repeat(66))], 'Vi'), /Invalid line/, 'same as each other');
    assert.throws(() => save(null, 'any', null, 'Vi'), /too long/, 'no lines at all');
    assert.deepEqual(stored(), NOTEPAD);
    save(null, 'any', [p('z'.repeat(65))], 'Vi');
    assert.ok(get(stored(), 'z'.repeat(64)), 'a long id by itself is cut and saved');
  });

  test('the stand-in used by the other tests answers like the real functions', async () => {
    const same = (blocks) => {
      // Leaves out the times set during the save, which can't match.
      return blocks.map((b) => {
        const out = { ...b };
        for (const k of ['editedAt', 'doneAt']) if (Date.parse(out[k]) > Date.parse('2026-06-01')) out[k] = 'now';
        return out;
      });
    };
    const p = (key, type = 'p') => ({ id: key, type, html: key });
    const cases = [
      ...Object.keys(USERS).map((who) => [who, 'link', tick, null]),
      [null, 'link', tick, 'Vi'], [null, 'any', NOTEPAD.slice(2, 5), ' Vi '], [null, 'any', [p('new'), p('b', 'todo')], 'v'.repeat(80)],
      [null, 'any', [], '  '], [null, 'view', [], 'Vi'], [null, 'priv', [], 'Vi'], [null, 'gone', [], 'Vi'],
      [null, 'any', [p('d')], 'Vi'], [null, 'any', [p('x', 'h')], 'Vi'], [null, 'any', [p('y'.repeat(65))], 'Vi'], [null, 'any', null, 'Vi'],
    ];
    for (const [who, section, blocks, name] of cases) {
      db.psql(`update projects set notepad_blocks = ${lit(NOTEPAD)}, notepad_rev = 1`);
      const user = who ? USERS[who] : null;
      const app = loadDataLayer({ user, projects: [{ id: PROJECT, name: 'P', share_token: TOKEN, notepad_blocks: NOTEPAD, notepad_rev: 1 }] });
      let real;
      try { real = same(save(user, section, blocks, name).notepad); } catch (err) { real = err.message.match(/ERROR: +(.*)/)[1]; }
      let fake;
      try { fake = same(plain((await app.Backend.saveSharedSection(TOKEN, section, blocks, 1, name)).blocks)); } catch (err) { fake = err.message; }
      const what = JSON.stringify([who, section, name && name.slice(0, 9)]);
      assert.deepEqual(fake, real, what);
      assert.deepEqual(same(plain(app.fake.project(PROJECT).notepad_blocks)), same(stored()), `${what}, stored`);
      assert.deepEqual(same(plain((await app.Backend.fetchShared(TOKEN)).project.sharedNotepad)), same(load()), `${what}, loaded again`);
    }
  });

  test('older functions plus the migrations, the newest one run twice, end up the same as schema.sql', () => {
    const functions = () => {
      // Describes our functions: definition (with volatility and search_path), owner rights and grants.
      return JSON.parse(db.psql(`select json_object_agg(p.proname, json_build_array(pg_get_functiondef(p.oid), p.proacl::text,
        p.provolatile, p.prosecdef, p.proconfig)) from pg_proc p join pg_language l on l.oid = p.prolang
        where p.pronamespace = 'public'::regnamespace and l.lanname in ('sql', 'plpgsql')`));
    };
    const wanted = functions();
    assert.deepEqual(Object.keys(wanted).sort(), ['get_shared_project', 'save_shared_section', 'shared_notepad']);
    // The migration of 2026-11-25 holds the older functions in full, so it stands in for the original schema.
    db.psql('drop function save_shared_section(uuid, text, jsonb, int, text); drop function shared_notepad(jsonb);');
    db.psql(read('backend/supabase/migrations/2026-11-25-notepad-sections.sql'));
    assert.match(JSON.stringify(load()), /old@example\.com/, 'these are not the older functions');
    const newest = read('backend/supabase/migrations/2026-12-24-shared-section-names.sql');
    db.psql(newest);
    db.psql(newest);
    assert.deepEqual(functions(), wanted);
  });
});
