// Everyday use of the data layer: projects, items, undo, notepad, import/export.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDataLayer, eventually } from '../helpers/data-layer.js';
import { plain } from '../helpers/project.js';

const P = 'project-1';
const seed = (extra = {}) => {
  // Builds a database with one project, a folder of two files and a README.
  return {
    projects: [{ id: P, name: 'Site', ...extra }],
    items: [
      { id: 'src', project_id: P, type: 'dir', name: 'src' },
      { id: 'a', project_id: P, parent_id: 'src', type: 'file', name: 'a.js', progress: 100 },
      { id: 'b', project_id: P, parent_id: 'src', type: 'file', name: 'b.js', progress: 0 },
      { id: 'readme', project_id: P, type: 'file', name: 'README.md', progress: 50 },
    ],
  };
};
const opened = async (extra) => {
  // Loads the sample project as its signed-in owner.
  const app = loadDataLayer(seed(extra));
  await app.open();
  return app;
};

test('creating a project and a file saves both', async () => {
  const { Store, fake, saved } = loadDataLayer();
  Store.reset({}, { writable: true });
  const p = Store.addProject('  My app  ');
  await saved();
  const f = Store.addItem({ projectId: p.id, type: 'file', name: 'index.html' });
  await saved();
  assert.equal(fake.project(p.id).name, 'My app');
  assert.equal(fake.item(f.id).project_id, p.id);
  assert.equal(Store.activeProject().id, p.id);
});

test('typing is saved once, after a pause, with the last value', async () => {
  const { Store, fake, saved } = await opened();
  for (const text of ['L', 'Lo', 'Login']) Store.updateItem('a', { description: text });
  assert.equal(Store.item('a').description, 'Login', 'shows immediately');
  assert.equal(fake.count('items.update'), 0, 'nothing sent yet');
  assert.equal(Store.hasUnsaved(), true);
  assert.ok(await eventually(() => fake.item('a').description === 'Login'), 'saves by itself');
  await saved();
  assert.equal(fake.count('items.update'), 1);
  assert.equal(Store.hasUnsaved(), false);
});

test('progress is limited to 0-100 and folders show the average', async () => {
  const { Store } = await opened();
  assert.equal(Store.progressOf('src'), 50);
  assert.equal(Store.isComputed('src'), true);
  Store.updateItem('b', { progress: 250 });
  assert.equal(Store.item('b').progress, 100);
  assert.equal(Store.progressOf('src'), 100);
  assert.deepEqual(plain(Store.projectStats(P)), { files: 3, dirs: 1, done: 2, notStarted: 0, inProgress: 1, progress: 83 });
});

test('folders sort before files, and paths include parents', async () => {
  const { Store } = await opened();
  assert.deepEqual(plain(Store.children(P, null).map((i) => i.name)), ['src', 'README.md']);
  assert.equal(Store.path('a'), 'src/a.js');
});

test('moving works, but not into itself or its own contents', async () => {
  const { Store, fake, saved } = await opened();
  assert.equal(Store.moveItem('readme', 'src'), true);
  await saved();
  assert.equal(fake.item('readme').parent_id, 'src');
  const inner = Store.addItem({ projectId: P, parentId: 'src', type: 'dir', name: 'inner' });
  assert.equal(Store.moveItem('src', 'src'), false);
  assert.equal(Store.moveItem('src', inner.id), false);
});

test('deleting a folder removes its contents, and undo brings them back', async () => {
  const { Store, fake, saved } = await opened();
  Store.deleteItem('src');
  await saved();
  assert.deepEqual(plain(fake.tables.items.map((i) => i.id)), ['readme']);
  Store.undo();
  await saved();
  assert.equal(fake.item('a').parent_id, 'src');
  assert.equal(fake.item('a').progress, 100);
  Store.redo();
  await saved();
  assert.equal(fake.item('a'), undefined);
});

test('undo reverts only the field that changed', async () => {
  const { Store, fake, saved } = await opened();
  Store.updateItem('a', { name: 'renamed.js' });
  Store.updateItem('a', { progress: 10 });
  Store.undo();
  assert.equal(Store.item('a').progress, 100);
  assert.equal(Store.item('a').name, 'renamed.js');
  Store.undo();
  await saved();
  assert.equal(fake.item('a').name, 'a.js');
  assert.equal(Store.history().canUndo, false);
  assert.equal(Store.history().canRedo, true);
});

test('deleting a project removes its items, and undo restores both', async () => {
  const { Store, fake, saved } = await opened();
  Store.deleteProject(P);
  await saved();
  assert.equal(fake.tables.projects.length + fake.tables.items.length, 0);
  Store.undo();
  await saved();
  assert.equal(fake.tables.projects.length, 1);
  assert.equal(fake.tables.items.length, 4);
});

test('pasting paths creates missing folders once', async () => {
  const { Store, fake, saved } = await opened();
  assert.equal(Store.bulkAdd(P, null, 'src/a.js\nsrc/ui/Button.js\n\ndocs/\n./src/ui/Card.js'), 4);
  await saved();
  assert.equal(fake.tables.items.length, 8);
  const button = fake.tables.items.find((i) => i.name === 'Button.js');
  assert.equal(Store.path(button.id), 'src/ui/Button.js');
  assert.equal(fake.tables.items.find((i) => i.name === 'docs').type, 'dir');
});

test('export then import makes a separate copy', async () => {
  const { Store, fake, saved } = await opened({ share_token: 'old-token' });
  const copy = Store.importProject(plain(Store.exportProject(P)));
  await saved();
  assert.notEqual(copy.id, P);
  assert.equal(fake.project(copy.id).share_token, null, 'a copy is not shared');
  const items = fake.tables.items.filter((i) => i.project_id === copy.id);
  assert.equal(items.length, 4);
  const parent = items.find((i) => i.name === 'src');
  assert.equal(items.find((i) => i.name === 'a.js').parent_id, parent.id);
  assert.throws(() => Store.importProject({ hello: 1 }), /not a ProjectPlanner export/);
});

test('sharing on gives a token, off removes it, and undo does not touch it', async () => {
  const { Store, fake, saved } = await opened();
  const token = Store.setSharing(P, true);
  await saved();
  assert.match(token, /^[0-9a-f-]{36}$/);
  assert.equal(fake.project(P).share_token, token);
  assert.equal(Store.history().canUndo, false);
  Store.setSharing(P, false);
  await saved();
  assert.equal(fake.project(P).share_token, null);
});

test('a read-only store never saves', async () => {
  const { Store, Backend, fake, saved } = loadDataLayer(seed());
  Store.reset(await Backend.fetchAll(), { writable: false });
  Store.updateItem('a', { description: 'x' });
  Store.setNotepad(P, [{ id: '1', type: 'p', html: 'x' }]);
  await saved();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fake.count('items.update') + fake.count('projects.update'), 0);
});

test('a failed save is reported', async () => {
  const { Store, fake, saved } = await opened();
  const errors = [];
  Store.onError((e) => errors.push(e.message));
  fake.fail('items.update');
  Store.updateItem('a', { description: 'x' });
  await saved();
  assert.deepEqual(errors, ['simulated network failure']);
});

test('notepad edits are saved and can be undone', async () => {
  const { Store, fake, saved } = await opened();
  Store.setNotepad(P, [{ id: '1', type: 'p', html: 'one' }], { coalesce: false });
  Store.setNotepad(P, [{ id: '1', type: 'p', html: 'one' }, { id: '2', type: 'todo', html: 'two' }], { coalesce: false });
  await saved();
  assert.deepEqual(plain(fake.project(P).notepad_blocks.map((b) => b.html)), ['one', 'two']);
  Store.undo();
  await eventually(() => fake.project(P).notepad_blocks.length === 1);
  assert.deepEqual(plain(fake.project(P).notepad_blocks.map((b) => b.html)), ['one']);
});

test("the owner's notepad save keeps a visitor's edit made at the same moment", async () => {
  const blocks = [{ id: 'h', type: 'h', html: 'Team', share: 'anyone', access: 'edit' }, { id: '1', type: 'p', html: 'one' }, { id: '2', type: 'p', html: 'two' }];
  const { Store, fake, saved } = await opened({ notepad_blocks: blocks, notepad_rev: 4 });
  // The visitor saves after the owner has read the page but before the owner's update lands.
  fake.before('projects.update', () => {
    fake.project(P).notepad_blocks[2].html = 'two (visitor)';
    fake.project(P).notepad_rev = 5;
  });
  const mine = plain(blocks);
  mine[1].html = 'one (owner)';
  Store.setNotepad(P, mine);
  await saved();
  assert.deepEqual(plain(fake.project(P).notepad_blocks.map((b) => b.html)), ['Team', 'one (owner)', 'two (visitor)']);
  assert.equal(fake.project(P).notepad_rev, 6);
  assert.equal(Store.activeProject().notepadBlocks[2].html, 'two (visitor)');
});

test('a newer page from polling keeps unsaved local edits on top', async () => {
  const blocks = [{ id: '1', type: 'p', html: 'one' }, { id: '2', type: 'p', html: 'two' }];
  const { Store } = await opened({ notepad_blocks: blocks, notepad_rev: 1 });
  Store.setNotepad(P, [{ id: '1', type: 'p', html: 'mine' }, blocks[1]]);
  assert.equal(Store.refreshNotepad(P, [blocks[0], { ...blocks[1], html: 'theirs' }], 2), true);
  assert.deepEqual(plain(Store.activeProject().notepadBlocks.map((b) => b.html)), ['mine', 'theirs']);
  assert.equal(Store.refreshNotepad(P, blocks, 1), false, 'older pages are ignored');
});

test('projects from before accounts are read, then kept only as a backup', () => {
  const old = JSON.stringify({ projects: [{ id: 'x', name: 'Old' }], items: { i: { id: 'i', projectId: 'x', name: 'f' } } });
  const { Store, localStorage } = loadDataLayer({}, { storage: { 'projectplanner.v1': old } });
  assert.equal(Store.readLegacyLocal()[0].items.length, 1);
  Store.markLegacyMoved();
  assert.equal(Store.readLegacyLocal().length, 0);
  assert.equal(localStorage.getItem('projectplanner.v1.moved-backup'), old);
});
