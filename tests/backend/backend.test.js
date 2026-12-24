// backend.js: talking to Supabase.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDataLayer } from '../helpers/data-layer.js';
import { plain } from '../helpers/project.js';

test('reports what is missing when it is not set up', () => {
  assert.equal(loadDataLayer({}, { config: false }).Backend.problem, 'missing-keys');
  assert.equal(loadDataLayer({}, { library: false }).Backend.problem, 'library-not-loaded');
  assert.equal(loadDataLayer().Backend.configured, true);
});

test('user info comes from the login, falling back to the email', async () => {
  const first = (seed) => {
    // Resolves with the first user the app is told about.
    return new Promise((resolve) => loadDataLayer(seed).Backend.onAuthChange((_, user) => resolve(plain(user))));
  };
  assert.deepEqual(
    await first({ user: { id: 'u1', email: 'a@example.com', user_metadata: { full_name: 'Ada', avatar_url: 'pic' } } }),
    { id: 'u1', email: 'a@example.com', name: 'Ada', avatar: 'pic' });
  assert.equal((await first({ user: { id: 'u1', email: 'a@example.com' } })).name, 'a@example.com');
  assert.equal(await first({}), null);
});

test('login returns to the page the user was on', async () => {
  const { Backend, fake } = loadDataLayer();
  await Backend.signIn('github');
  assert.deepEqual(plain(fake.log[0].body), { provider: 'github', options: { redirectTo: 'http://localhost:5173/' } });
});

test('a Google token is passed on with its nonce, and a refusal is reported', async () => {
  const { Backend, fake } = loadDataLayer();
  assert.equal(Backend.googleClientId, null, 'without a client ID the app must use the other Google login');
  await Backend.signInWithGoogle('token', 'nonce');
  assert.deepEqual(plain(fake.log[0].body), { provider: 'google', token: 'token', nonce: 'nonce' });
  assert.equal(Backend.userId(), 'g1');
  fake.fail('auth.tokenResult', 1, { message: 'Bad ID token', code: 'bad_id_token', status: 400 });
  await assert.rejects(Backend.signInWithGoogle('token', 'nonce'), { message: 'Bad ID token' });
});

test('loads more than 1000 items', async () => {
  const items = Array.from({ length: 2300 }, (_, i) => ({ id: `i${i}`, project_id: 'p', type: 'file', name: `f${i}`, created_at: new Date(i * 1000).toISOString() }));
  const { Backend } = loadDataLayer({ projects: [{ id: 'p', name: 'Big' }], items });
  const data = await Backend.fetchAll();
  assert.equal(new Set(data.items.map((i) => i.id)).size, 2300);
});

test('loads more than 1000 items that were all created at the same moment', async () => {
  // Imported and pasted items share one time, so the order between them must be settled some other way.
  const items = Array.from({ length: 2300 }, (_, i) => ({ id: `i${i}`, project_id: 'p', type: 'file', name: `f${i}`, created_at: '2026-01-01T00:00:00.000Z' }));
  const { Backend } = loadDataLayer({ projects: [{ id: 'p', name: 'Big' }], items });
  const ids = (await Backend.fetchAll()).items.map((i) => i.id);
  assert.equal(ids.length, 2300);
  assert.equal(new Set(ids).size, 2300, 'some items were loaded twice and others not at all');
});

test('a failed visitor save says whether it was refused or got no reply', async () => {
  const section = { projects: [{ id: 'p', name: 'S', share_token: 't', notepad_blocks: [{ id: 'h', type: 'h', share: 'anyone', access: 'view' }] }] };
  const { Backend, fake } = loadDataLayer(section);
  const details = async () => {
    // Returns the details of a save that must fail.
    const err = await Backend.saveSharedSection('t', 'h', [], 0, 'Bo').then(() => assert.fail('it was saved'), (e) => e);
    return [err.conflict, err.code, err.status];
  };
  assert.deepEqual(await details(), [false, 'P0001', 400]);
  fake.fail('rpc.save_shared_section');
  assert.deepEqual(await details(), [false, '', 0]);
});

test('a dead share link gives null', async () => {
  assert.equal(await loadDataLayer().Backend.fetchShared('nope'), null);
});

test('a visitor saving an outdated section gets a conflict', async () => {
  const { Backend } = loadDataLayer({ projects: [{ id: 'p', name: 'S', share_token: 't', notepad_rev: 3, notepad_blocks: [{ id: 'h', type: 'h', share: 'anyone', access: 'edit' }] }] });
  await assert.rejects(Backend.saveSharedSection('t', 'h', [], 2, 'Bo'), (e) => e.conflict === true);
  const res = await Backend.saveSharedSection('t', 'h', [{ id: '1', type: 'p', html: 'hi' }], 3, 'Bo');
  assert.equal(res.rev, 4);
});

test('failures are thrown, not swallowed', async () => {
  const { Backend, fake } = loadDataLayer();
  fake.fail('projects.select');
  await assert.rejects(Backend.fetchAll(), { message: 'simulated network failure' });
});
