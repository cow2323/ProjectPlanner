// What happens when saves fail: retries, lost replies, rejected values and changes of account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDataLayer, eventually } from '../helpers/data-layer.js';
import { plain } from '../helpers/project.js';

const P = 'project-1';
const REQUESTS = ['insertProject', 'insertItems', 'updateItem', 'updateProject', 'deleteItems', 'deleteProject', 'mutateNotepad'];

const sleep = (ms) => {
  // Waits in real time.
  return new Promise((r) => setTimeout(r, ms));
};

const line = (id, html = id) => {
  // Builds a plain notepad line.
  return { id, type: 'p', html };
};

const open = async () => {
  // Opens two projects as user u1 and collects reported save failures in app.errors.
  const app = loadDataLayer({
    user: { id: 'u1', email: 'a@example.com' },
    projects: [{ id: P, name: 'Site', notepad_blocks: [], notepad_rev: 1 }, { id: 'project-2', name: 'Two' }],
    items: [
      { id: 'dir', project_id: P, type: 'dir', name: 'dir' },
      { id: 'a', project_id: P, parent_id: 'dir', type: 'file', name: 'a' },
      { id: 'b', project_id: P, type: 'file', name: 'b' },
    ],
  });
  await sleep(3); // lets the login event arrive
  await app.open();
  app.errors = [];
  app.Store.onError((err) => app.errors.push(err));
  return app;
};

const loseReplies = (Backend, method, times) => {
  // Makes requests reach the database but look like a lost connection to the app.
  const real = Backend[method];
  let left = times;
  Backend[method] = async (...args) => {
    const result = await real.apply(Backend, args);
    if (left-- > 0) throw Object.assign(new Error('Failed to fetch'), { status: 0 });
    return result;
  };
};

const rejectWhen = (Backend, method, isBad) => {
  // Refuses matching requests like a Postgres check constraint. Returns a counter of refusals.
  const real = Backend[method];
  const refused = { count: 0 };
  Backend[method] = async (...args) => {
    if (!isBad(...args)) return real.apply(Backend, args);
    refused.count++;
    throw Object.assign(new Error('violates check constraint'), { code: '23514', status: 400 });
  };
  return refused;
};

const assertAllSaved = ({ Store, fake }) => {
  // Checks that the database holds exactly what is on screen.
  const onScreen = [];
  const walk = (projectId, parentId) => {
    // Collects everything inside a folder, at any depth.
    for (const i of Store.children(projectId, parentId)) {
      onScreen.push([i.id, i.parentId, i.name, i.progress, i.icon]);
      walk(projectId, i.id);
    }
  };
  for (const p of Store.projects()) {
    assert.equal(fake.project(p.id).name, p.name);
    assert.deepEqual(plain(fake.project(p.id).notepad_blocks), plain(p.notepadBlocks));
    walk(p.id, null);
  }
  const stored = fake.tables.items.map((r) => [r.id, r.parent_id ?? null, r.name, r.progress ?? 0, r.icon ?? null]);
  assert.deepEqual(plain(stored).sort(), plain(onScreen).sort());
  assert.equal(fake.tables.projects.length, Store.projects().length);
  assert.equal(Store.hasUnsaved(), false);
};

for (const method of REQUESTS) {
  test(`${method}: a save whose reply is lost ends up right, also after undo and redo`, async () => {
    const app = await open();
    const { Store } = app;
    loseReplies(app.Backend, method, 2);
    const p = Store.addProject('New');
    Store.addItem({ projectId: p.id, type: 'dir', name: 'folder' });
    Store.updateItem('a', { progress: 7 });
    Store.deleteItem('b');
    Store.deleteProject('project-2');
    Store.renameProject(P, 'Renamed');
    Store.setNotepad(P, [line('n')], { coalesce: false });
    await sleep(14);
    while (Store.undo());
    await app.saved();
    assertAllSaved(app);
    assert.equal(Store.item('a').progress, 0);
    while (Store.redo());
    await app.saved();
    assertAllSaved(app);
    assert.equal(Store.item('a').progress, 7);
  });
}

test('an edit made during a retry wins, other projects save meanwhile, and the user is told once', async () => {
  const app = await open();
  app.fake.fail('items.update', 4);
  app.Store.updateItem('a', { description: 'old' });
  app.Store.flushAll();
  await eventually(() => app.errors.length);
  app.Store.updateItem('a', { description: 'new' });
  app.Store.renameProject('project-2', 'Quick');
  assert.ok(await eventually(() => app.fake.project('project-2').name === 'Quick'));
  await app.saved();
  assert.equal(app.fake.item('a').description, 'new');
  assert.equal(app.errors.length, 1);
  assert.equal(app.errors[0].willRetry, true);
});

test('a rejected value stays unsaved without being resent, and the rest is saved', async () => {
  const app = await open();
  const refused = rejectWhen(app.Backend, 'updateItem', (id, patch) => patch.name === 'BAD');
  app.Store.updateItem('a', { name: 'BAD', progress: 9 });
  await app.saved();
  assert.equal(app.fake.item('a').progress, 9);
  assert.equal(app.Store.hasUnsaved(), true);
  assert.deepEqual(app.errors.map((e) => e.willRetry), [false]);
  const before = refused.count;
  app.Store.updateItem('b', { progress: 5 });
  await app.saved();
  assert.equal(app.fake.item('b').progress, 5);
  assert.equal(refused.count, before, 'the same bad value was sent again');
  app.Store.updateItem('a', { name: 'good' });
  await app.saved();
  assertAllSaved(app);
});

test('a file moved out of a folder survives deleting the folder while saves fail', async () => {
  const app = await open();
  app.fake.fail('items.update', 2);
  app.Store.moveItem('a', null);
  app.Store.deleteItem('dir');
  await app.saved();
  assertAllSaved(app);
  assert.ok(app.fake.item('a'));
});

for (const [who, user] of [['signing out', null], ['switching account', { id: 'u2', email: 'b@example.com' }]]) {
  test(`${who} during a retry sends nothing more and reports the loss`, async () => {
    const app = await open();
    for (const op of ['items.update', 'projects.insert', 'projects.select']) app.fake.fail(op, 2);
    app.Store.updateItem('a', { progress: 3 });
    app.Store.addProject('New');
    app.Store.setNotepad(P, [line('n')]);
    app.Store.flushAll();
    await eventually(() => app.errors.length);
    await sleep(4);
    app.fake.setUser(user);
    const sent = app.fake.log.length;
    app.Store.updateItem('b', { progress: 1 });
    app.Store.flushAll();
    await sleep(200);
    assert.equal(app.fake.log.length, sent);
    app.Store.reset({}, { writable: !!user });
    await sleep(100);
    assert.equal(app.fake.log.length, sent);
    assert.match(app.errors.at(-1).message, /signed out/);
  });
}

test('a switch of user between reading and saving the notepad stops the save', async () => {
  const app = await open();
  app.fake.before('projects.select', () => app.fake.setUser({ id: 'u2', email: 'b@example.com' }));
  app.Store.setNotepad(P, [line('n')]);
  app.Store.flushAll();
  await sleep(100);
  assert.equal(app.fake.count('projects.update'), 0);
});

test('a long notepad keeps every line through edits, undo and a visitor adding one', async () => {
  const app = await open();
  app.Store.setNotepad(P, Array.from({ length: 1500 }, (_, i) => line(`l${i}`)), { coalesce: false });
  await app.saved();
  const stored = () => {
    // Reads the notepad lines in the database.
    return app.fake.project(P).notepad_blocks;
  };
  const page = plain(app.Store.activeProject().notepadBlocks);
  page[1400].html = 'edited';
  app.fake.before('projects.update', () => { stored().push(line('visitor')); app.fake.project(P).notepad_rev++; });
  app.Store.setNotepad(P, page, { coalesce: false });
  await app.saved();
  assert.equal(stored().length, 1501);
  assert.equal(stored()[1400].html, 'edited');
  app.Store.undo();
  await app.saved();
  assert.equal(stored().length, 1501);
  assert.equal(stored()[1400].html, 'l1400');
  assertAllSaved(app);
});
