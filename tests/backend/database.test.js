// The security rules in backend/supabase/schema.sql, run on a throwaway local Postgres.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { hasPostgres, startPostgres, lit } from '../helpers/postgres.js';
import { known, read, ROOT } from '../helpers/project.js';
import fs from 'node:fs';
import path from 'node:path';

const ANA = '00000000-0000-4000-8000-00000000000a';
const BEN = '00000000-0000-4000-8000-00000000000b';
const PROJECT = '00000000-0000-4000-8000-0000000000f1';
const OTHER = '00000000-0000-4000-8000-0000000000f2';
const TOKEN = '00000000-0000-4000-8000-0000000000c1';
const NOTEPAD = [
  { id: 'top', type: 'p', html: 'PRIVATE top' },
  { id: 'any', type: 'h', html: 'Anyone', share: 'anyone', access: 'edit' },
  { id: 'any1', type: 'todo', html: 'open task', done: false },
  { id: 'priv', type: 'h', html: 'PRIVATE heading', share: 'private' },
  { id: 'priv1', type: 'p', html: 'PRIVATE line' },
  { id: 'view', type: 'h', html: 'View only', share: 'anyone', access: 'view' },
  { id: 'view1', type: 'p', html: 'look' },
];
const LINK = [{ id: 'link', type: 'h', html: 'Members', share: 'link', access: 'edit' }, { id: 'link1', type: 'p', html: 'members only' }];

describe('database rules', { skip: hasPostgres ? false : 'Postgres is not installed' }, () => {
  let db;
  before(() => {
    db = startPostgres();
    db.psql(read('backend/supabase/schema.sql'));
    db.psql(`insert into auth.users values (${lit(ANA)}, 'ana@example.com', '{"full_name":"Ana"}'), (${lit(BEN)}, 'ben@example.com', '{"full_name":"Ben"}')`);
  });
  after(() => db && db.stop());

  const setNotepad = (blocks) => {
    // Puts blocks in Ana's notepad and resets its revision to 1.
    return db.psql(`update projects set notepad_blocks = ${lit(blocks)}, notepad_rev = 1 where id = ${lit(PROJECT)}`);
  };
  beforeEach(() => {
    db.psql('truncate projects cascade');
    db.as(ANA, `insert into projects (id, name, share_token) values (${lit(PROJECT)}, 'Ana project', ${lit(TOKEN)})`);
    db.as(BEN, `insert into projects (id, name) values (${lit(OTHER)}, 'Ben project')`);
    db.as(ANA, `insert into items (project_id, type, name) values (${lit(PROJECT)}, 'file', 'a.js')`);
    setNotepad(NOTEPAD);
  });

  const shared = (user, token = TOKEN) => {
    // Loads a shared project as this user (null = logged out).
    return JSON.parse(db.as(user, `select get_shared_project(${lit(token)})`) || 'null');
  };
  const save = (user, section, blocks, { rev = 1, name = null } = {}) => {
    // Saves a shared section as this user (null = logged out).
    return JSON.parse(db.as(user,
      `select save_shared_section(${lit(TOKEN)}, ${lit(section)}, ${lit(blocks)}, ${rev}, ${name === null ? 'null' : lit(name)})`));
  };
  const stored = () => {
    // Reads Ana's notepad straight from the table.
    return JSON.parse(db.psql(`select notepad_blocks from projects where id = ${lit(PROJECT)}`));
  };

  test('the schema can be run again, and migrations apply on top', () => {
    db.psql(read('backend/supabase/schema.sql'));
    const dir = path.join(ROOT, 'backend/supabase/migrations');
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) db.psql(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.equal(shared(null).project.name, 'Ana project');
    // Older migrations bring back older functions; the other tests are about schema.sql.
    db.psql(read('backend/supabase/schema.sql'));
  });

  test('users see only their own projects and items', () => {
    assert.equal(db.as(ANA, 'select name from projects'), 'Ana project');
    assert.equal(db.as(BEN, 'select name from projects'), 'Ben project');
    assert.equal(db.as(BEN, 'select count(*) from items'), '0');
  });

  test("users cannot change, delete or add to someone else's project", () => {
    db.as(BEN, `update projects set name = 'hacked'; delete from projects where id = ${lit(PROJECT)}; delete from items`);
    assert.equal(db.as(ANA, 'select name from projects'), 'Ana project');
    assert.equal(db.as(ANA, 'select count(*) from items'), '1');
    assert.throws(() => db.as(BEN, `insert into items (project_id, type, name) values (${lit(PROJECT)}, 'file', 'x')`), /row-level security/);
    assert.throws(() => db.as(BEN, `insert into projects (name, owner_id) values ('x', ${lit(ANA)})`), /row-level security/);
  });

  test('logged-out visitors cannot read or write the tables', () => {
    for (const sql of ['select * from projects', 'select * from items', "insert into projects (name) values ('x')"]) {
      assert.throws(() => db.as(null, sql), /permission denied/, sql);
    }
  });

  test('deleting a project deletes its items; deleting a user deletes their projects', () => {
    db.as(ANA, 'delete from projects');
    assert.equal(db.psql('select count(*) from items'), '0');
    db.psql(`begin; delete from auth.users where id = ${lit(BEN)}; do $$ begin assert (select count(*) from public.projects) = 0; end $$; rollback;`);
  });

  test('bad values are refused', () => {
    assert.throws(() => db.as(ANA, 'update items set progress = 101'), /check constraint/);
    assert.throws(() => db.as(ANA, "update projects set name = ''"), /check constraint/);
  });

  test('a share link shows the project but never private notes', () => {
    const d = shared(null);
    assert.equal(d.items.length, 1);
    assert.deepEqual(d.project.notepad.map((b) => b.id), ['any', 'any1', 'view', 'view1']);
    assert.doesNotMatch(JSON.stringify(d), /PRIVATE|owner_id|share_token/);
  });

  test('a wrong or switched-off link shows nothing', () => {
    assert.equal(shared(null, OTHER), null);
    db.as(ANA, 'update projects set share_token = null');
    assert.equal(shared(null), null);
  });

  test('a visitor with a name can edit an "anyone" section, and only that section', () => {
    const res = save(null, 'any', [{ id: 'any1', type: 'todo', html: 'open task', done: true }, { id: 'n', type: 'p', html: 'new' }], { name: 'Vi' });
    assert.equal(res.rev, 2);
    assert.doesNotMatch(JSON.stringify(res), /PRIVATE/);
    const now = stored();
    assert.deepEqual(now.map((b) => b.id), ['top', 'any', 'any1', 'n', 'priv', 'priv1', 'view', 'view1']);
    assert.equal(now[1].editedBy, 'Vi');
    assert.equal(now[2].doneBy, 'Vi');
  });

  test('visitors are refused when the rules say so', () => {
    const line = [{ id: 'n', type: 'p', html: 'x' }];
    assert.throws(() => save(null, 'any', line, { name: '  ' }), /Type your name/);
    assert.throws(() => save(null, 'view', line, { name: 'Vi' }), /only view/);
    assert.throws(() => save(null, 'priv', line, { name: 'Vi' }), /isn't shared/);
    assert.throws(() => save(null, 'any', line, { name: 'Vi', rev: 0 }), /conflict/);
    assert.throws(() => save(null, 'any', [{ id: 'n', type: 'h', html: 'x' }], { name: 'Vi' }), /Only text, lists/);
    assert.throws(() => save(null, 'any', [{ id: 'priv1', type: 'p', html: 'x' }], { name: 'Vi' }), /Invalid line/);
    assert.throws(() => save(null, 'any', Array.from({ length: 301 }, (_, i) => ({ id: `n${i}`, type: 'p', html: '' })), { name: 'Vi' }), /too long/);
    assert.deepEqual(stored(), NOTEPAD);
  });

  test('a "People with link" section can be edited only after logging in, under the real name', () => {
    setNotepad(LINK);
    assert.throws(() => save(null, 'link', [], { name: 'Vi' }), /Log in/);
    save(BEN, 'link', [{ id: 'link1', type: 'p', html: 'edited' }], { name: 'Someone else' });
    assert.equal(stored()[0].editedBy, 'Ben');
  });

  test('a logged-in visitor can read a "People with link" section', () => {
    setNotepad(LINK);
    assert.equal(shared(BEN).project.notepad.length, 2);
  });

  // Asserts what README.md says ("must log in"). If reading without login turns out to be intended,
  // change the README and reverse this test.
  test('a logged-out visitor cannot read a "People with link" section', known('login is only enforced for editing'), () => {
    setNotepad(LINK);
    assert.ok(!JSON.stringify(shared(null)).includes('members only'), 'readable without logging in');
  });
});
