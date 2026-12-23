// Problems listed in backend/AGENTS.md. Each test asserts the correct behaviour.
// The "People with link" one is in database.test.js, because it needs real Postgres.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDataLayer, eventually } from '../helpers/data-layer.js';
import { known, plain, read } from '../helpers/project.js';

const P = 'project-1';
const seed = (blocks = []) => {
  // Builds a database with one project, one file and the given notepad.
  return {
    projects: [{ id: P, name: 'Site', notepad_blocks: blocks }],
    items: [{ id: 'a', project_id: P, type: 'file', name: 'a.js' }],
  };
};

for (const [what, op, edit, stored] of [
  ['an item edit', 'items.update', (s) => s.updateItem('a', { description: 'important' }), (f) => f.item('a').description === 'important'],
  ['a project rename', 'projects.update', (s) => s.renameProject(P, 'important'), (f) => f.project(P).name === 'important'],
]) {
  test(`${what} still reaches the database after one failed save`, known('failed saves are lost'), async () => {
    const app = loadDataLayer(seed());
    await app.open();
    app.fake.fail(op);
    edit(app.Store);
    await app.saved();
    assert.ok(app.fake.count(op) >= 1, 'the first save was tried (and failed)');
    assert.ok(await eventually(() => { app.Store.flushAll(); return stored(app.fake); }), 'the edit was never sent again');
  });
}

test('while a save has failed, the app still counts the edit as unsaved', known('failed saves are lost'), async () => {
  const app = loadDataLayer(seed());
  await app.open();
  app.fake.fail('items.update', 1000);
  app.Store.updateItem('a', { description: 'important' });
  app.Store.flushAll();
  await eventually(() => app.fake.count('items.update') > 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(app.Store.hasUnsaved(), true, 'so closing the tab would not warn');
});

test('editing one line of a 700-line notepad keeps the other lines', known('large notepads lose content'), async () => {
  const blocks = Array.from({ length: 700 }, (_, i) => ({ id: `b${i}`, type: 'p', html: `line ${i}` }));
  const app = loadDataLayer(seed(blocks));
  await app.open();
  const edited = plain(app.Store.activeProject().notepadBlocks);
  edited[0].html = 'changed';
  app.Store.setNotepad(P, edited);
  await app.saved();
  const after = app.fake.project(P).notepad_blocks;
  assert.equal(after[0].html, 'changed');
  assert.equal(after.length, 700, 'lines were deleted from the database');
});

for (const file of ['backend/js/config.js', 'SETUP.md']) {
  test(`${file} does not call share links read-only`, known('out-of-date wording'), () => {
    assert.ok(!/share links are read-only/i.test(read(file).replace(/\s*\n[\s*]*/g, ' ')), 'shared notepad sections can be editable');
  });
}
