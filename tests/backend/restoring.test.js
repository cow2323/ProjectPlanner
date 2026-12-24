// Projects and items deleted by this tab or another one: restoring them, and edits that arrive too late.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDataLayer, eventually } from '../helpers/data-layer.js';
import { plain } from '../helpers/project.js';

const P = 'project-1';
const TOKEN = 'token-1';
const line = (id, html = id) => {
  // Builds a plain notepad line.
  return { id, type: 'p', html };
};
const PAGE = [{ id: 'S', type: 'h', html: 'S', share: 'anyone', access: 'edit' }, line('s')];

const open = async (rev = 1) => {
  // Opens a shared project with one file as its owner, collecting reported failures in app.errors.
  const app = loadDataLayer({
    user: { id: 'u1', email: 'a@example.com' },
    projects: [{ id: P, name: 'Site', share_token: TOKEN, notepad_blocks: PAGE, notepad_rev: rev }],
    items: [{ id: 'f', project_id: P, type: 'file', name: 'f.js' }, { id: 'g', project_id: P, type: 'file', name: 'g.js' }],
  });
  await eventually(() => app.Backend.userId());
  await app.open();
  app.errors = [];
  app.Store.onError((err) => app.errors.push(err));
  app.html = () => {
    // Returns the text of the notepad lines in the database.
    return plain(app.fake.project(P).notepad_blocks.map((b) => b.html));
  };
  return app;
};

test("delete, undo, link off, redo, undo: the link stays off and a visitor's edit stays", async () => {
  const app = await open();
  const { Store, Backend, fake } = app;
  Store.deleteProject(P);
  Store.undo();
  await app.saved();
  const shared = await Backend.fetchShared(TOKEN);
  const saved = await Backend.saveSharedSection(TOKEN, 'S', [line('s'), line('v', 'from a visitor')], shared.project.notepadRev, 'Vi');
  Store.refreshNotepad(P, plain(fake.project(P).notepad_blocks), saved.rev);
  Store.setSharing(P, false);
  await app.saved();
  Store.redo();
  await app.saved();
  assert.equal(fake.project(P), undefined);
  Store.undo();
  await app.saved();
  assert.equal(fake.project(P).share_token, null);
  assert.deepEqual(app.html(), ['S', 's', 'from a visitor']);
  assert.equal(fake.tables.items.length, 2);
  assert.equal(Store.hasUnsaved(), false);
});

test('a visitor page from before a delete and undo cannot overwrite newer text', async () => {
  const app = await open(1);
  const old = (await app.Backend.fetchShared(TOKEN)).project.notepadRev;
  app.Store.deleteProject(P);
  await app.saved();
  app.Store.undo();
  await app.saved();
  app.Store.setNotepad(P, [PAGE[0], line('s', 'newer')]);
  await app.saved();
  await assert.rejects(app.Backend.saveSharedSection(TOKEN, 'S', [line('s', 'outdated')], old, 'Vi'), (e) => e.conflict === true);
  assert.deepEqual(app.html(), ['S', 'newer']);
});

test('a lost reply while restoring a project with a used notepad is sorted out', async () => {
  const app = await open(5);
  app.Store.deleteProject(P);
  await app.saved();
  app.fake.loseReply('projects.insert');
  app.Store.undo();
  await app.saved();
  assert.equal(app.fake.count('projects.insert'), 2, 'the reply was lost and the insert tried again');
  assert.equal(app.Store.hasUnsaved(), false);
  assert.equal(app.fake.tables.items.length, 2);
  // The page must still count as saved: a visitor's edit is not overwritten by the owner's next save.
  const rev = (await app.Backend.fetchShared(TOKEN)).project.notepadRev;
  await app.Backend.saveSharedSection(TOKEN, 'S', [line('s', 'from a visitor')], rev, 'Vi');
  app.Store.setNotepad(P, [line('top'), ...plain(app.Store.projects()[0].notepadBlocks)]);
  await app.saved();
  assert.deepEqual(app.html(), ['top', 'S', 'from a visitor']);
});

for (const [what, remove, edit] of [
  ['a file', (f) => { f.tables.items = f.tables.items.filter((i) => i.id !== 'f'); }, (s) => s.updateItem('f', { description: 'work' })],
  ['a project', (f) => { f.tables.projects = []; }, (s) => s.renameProject(P, 'work')],
]) {
  test(`editing ${what} that was deleted elsewhere is reported and stays unsaved`, async () => {
    const app = await open();
    remove(app.fake);
    edit(app.Store);
    await app.saved();
    assert.equal(app.Store.hasUnsaved(), true);
    assert.equal(app.errors.length, 1);
    assert.match(app.errors[0].message, /deleted in another tab/);
    assert.equal(app.errors[0].willRetry, false);
  });
}

test('one file deleted elsewhere does not keep other edits from being saved', async () => {
  const app = await open();
  app.fake.tables.items = app.fake.tables.items.filter((i) => i.id !== 'f');
  app.Store.updateItem('f', { description: 'work' });
  app.Store.updateItem('g', { description: 'other work' });
  await app.saved();
  assert.equal(app.fake.item('g').description, 'other work');
  assert.equal(app.Store.hasUnsaved(), true);
});
