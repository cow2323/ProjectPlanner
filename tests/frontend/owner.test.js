// Everyday use when logged in, and the logged-out screens.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hasChrome, browserSuite } from '../helpers/browser.js';
import { owner, PROJECT, USER } from '../helpers/samples.js';

const skip = hasChrome ? false : 'Google Chrome is not installed';
const fakeGoogle = (page) => {
  // Puts a stand-in for Google's sign-in library on the page. Its button logs in with the token "tok".
  return page.eval(() => {
    let config;
    window.google = { accounts: { id: {
      initialize(c) { config = c; window.googleConfig = c; },
      renderButton(box) {
        const b = document.createElement('button');
        b.id = 'fakeGoogle';
        b.textContent = 'Continue with Google';
        b.onclick = () => config.callback({ credential: 'tok' });
        box.append(b);
      },
    } } };
  });
};
const names = (page) => {
  // Returns the file and folder names shown in the tree.
  return page.texts('#tree .row-name');
};

describe('logged out', { skip }, () => {
  const use = browserSuite({ before, after });

  test('shows the welcome screen, and creating a project asks for login', () => use({}, {}, async (page) => {
    assert.equal(await page.text('#welcomeTitle'), 'Plan your project file by file');
    assert.equal(await page.visible('#workspace'), false);
    await page.click('#welcomeActions button', { text: 'Create a new project' });
    await page.waitFor(() => document.querySelector('#loginDialog').open);
    await page.click('[data-provider="github"]');
    assert.equal(await page.waitFor(() => fake.log.find((r) => r.op === 'auth.signIn')?.body.provider), 'github');
  }));

  test('a login that cannot start shows why', () => use({ fail: [['auth.signInResult', 1]] }, {}, async (page) => {
    await page.click('#loginBtn');
    await page.click('[data-provider="google"]');
    await page.waitFor(() => document.querySelector('#loginError').innerText.includes('simulated network failure'));
  }));

  test('Google’s own button logs in on the page and carries on', () => use({}, {}, async (page) => {
    await fakeGoogle(page);
    await page.click('#welcomeActions button', { text: 'Create a new project' });
    await page.click('#fakeGoogle');
    // The new project dialog opens by itself after logging in, in place of the login dialog.
    await page.waitFor(() => document.querySelector('#textDialog').open && !document.querySelector('#loginDialog').open);
    const sent = await page.eval(() => fake.log.find((r) => r.op === 'auth.signInWithIdToken').body);
    assert.equal(sent.token, 'tok');
    // Google must get the hash of the nonce that Supabase gets, or Supabase refuses the login.
    assert.equal(await page.eval(() => window.googleConfig.nonce), createHash('sha256').update(sent.nonce).digest('hex'));
    assert.match(await page.eval(() => window.googleConfig.client_id), /\.apps\.googleusercontent\.com$/);
  }));

  test('a refused Google login shows why and can be tried again', () => use({ fail: [['auth.tokenResult', 1]] }, {}, async (page) => {
    await fakeGoogle(page);
    await page.click('#loginBtn');
    assert.equal(await page.visible('[data-provider="google"]'), false, 'two Google buttons are shown');
    const first = await page.waitFor(() => window.googleConfig?.nonce);
    await page.click('#fakeGoogle');
    await page.waitFor(() => document.querySelector('#loginError').innerText.includes('simulated network failure'));
    await page.waitFor((n) => window.googleConfig.nonce !== n, first);
    await page.click('#fakeGoogle');
    await page.waitFor(() => !document.querySelector('#loginDialog').open && !document.querySelector('#accountBtn').hidden);
    assert.equal(await page.eval(() => fake.log.filter((r) => r.op === 'auth.signInWithIdToken').length), 2);
  }));

  test('while Supabase checks a Google login, the dialog says so', () => use({}, {}, async (page) => {
    await fakeGoogle(page);
    await page.eval(() => fake.hold('auth.tokenResult'));
    await page.click('#loginBtn');
    await page.click('#fakeGoogle');
    await page.waitFor(() => document.querySelector('#loginStatus').innerText === 'Logging you in…');
    assert.equal(await page.visible('.login-buttons'), false, 'the buttons can be pressed again');
    await page.eval(() => fake.release('auth.tokenResult'));
    await page.waitFor(() => !document.querySelector('#loginDialog').open);
  }));

  test('without Google’s library, login uses our own button', () => use({}, {}, async (page) => {
    await page.click('#loginBtn'); // the test browser has no internet, so the library can't load
    await page.click('[data-provider="google"]');
    assert.equal(await page.waitFor(() => fake.log.find((r) => r.op === 'auth.signIn')?.body.provider), 'google');
    assert.equal(await page.visible('#googleButton'), false);
  }));
});

describe('logged in', { skip }, () => {
  const use = browserSuite({ before, after });

  test('a new user creates a first project', () => use({ user: USER }, {}, async (page) => {
    assert.equal(await page.text('#welcomeTitle'), 'Create your first project');
    await page.click('#newProjectBtn');
    await page.type('My app');
    await page.press('Enter');
    await page.waitFor(() => document.querySelector('.summary-title')?.innerText === 'My app');
    await page.waitFor(() => fake.tables.projects[0]?.name === 'My app');
  }));

  test('shows the tree, the totals and who is logged in', () => use(owner(), {}, async (page) => {
    assert.deepEqual(await names(page), ['src', 'a.js', 'b.js', 'README.md']);
    assert.equal(await page.text('.summary-pct'), '50%');
    assert.equal(await page.eval(() => document.querySelector('#accountBtn').getAttribute('aria-label')), 'Account: Ana Lee');
  }));

  test('adding a file, describing it and marking it done saves everything', () => use(owner(), {}, async (page) => {
    await page.click('.row[data-id="src"] .row-name');
    await page.click('#addFileBtn');
    await page.type('Login.jsx');
    await page.click('#descInput');
    await page.type('The login form');
    await page.click('.quick .chip', { text: 'Done' });
    await page.waitFor(() => { const i = fake.tables.items.find((x) => x.name === 'Login.jsx'); return i && i.description === 'The login form' && i.progress === 100 && i.parent_id === 'src'; });
    assert.equal(await page.text('#statusBadge'), 'Done');
  }));

  test('a new folder goes to the root when a file is selected', () => use(owner(), {}, async (page) => {
    await page.click('.row[data-id="a"] .row-name');
    await page.click('#addDirBtn');
    await page.waitFor(() => { const i = fake.tables.items.find((x) => x.name === 'new-folder'); return i && i.parent_id === null; });
  }));

  test('renaming in the tree: double-click, F2, and Escape to cancel', () => use(owner(), {}, async (page) => {
    await page.click('.row[data-id="readme"] .row-name', { count: 2 });
    await page.waitFor(() => document.activeElement.className === 'row-rename');
    await page.type('NOTES.md');
    await page.press('Enter');
    await page.waitFor(() => fake.item('readme').name === 'NOTES.md');
    await page.press('F2');
    await page.waitFor(() => document.activeElement.className === 'row-rename');
    await page.type('oops');
    await page.press('Escape');
    assert.ok((await names(page)).includes('NOTES.md'));
  }));

  test('deleting asks first, and undo brings it back', () => use(owner(), {}, async (page) => {
    await page.click('.row[data-id="src"] .row-name');
    await page.press('Delete');
    await page.waitFor(() => document.querySelector('#confirmDialog').open);
    await page.click('#confirmOk');
    await page.waitFor(() => fake.tables.items.length === 1);
    assert.deepEqual(await names(page), ['README.md']);
    await page.press('z', { ctrl: true });
    await page.waitFor(() => fake.tables.items.length === 4);
    assert.deepEqual(await names(page), ['src', 'a.js', 'b.js', 'README.md']);
  }));

  test('arrow keys move, collapse and expand', () => use(owner(), {}, async (page) => {
    await page.click('.row[data-id="src"] .row-name');
    await page.press('ArrowLeft');
    assert.deepEqual(await names(page), ['src', 'README.md']);
    await page.press('ArrowRight');
    await page.press('ArrowDown');
    assert.equal(await page.eval(() => document.querySelector('.row.selected').dataset.id), 'a');
  }));

  test('search looks in names and descriptions; hide done hides finished files', () => use(owner(), {}, async (page) => {
    await page.click('#searchInput');
    await page.type('login');
    assert.deepEqual(await names(page), ['src', 'a.js']);
    await page.eval(() => { const s = document.querySelector('#searchInput'); s.value = ''; s.dispatchEvent(new Event('input')); });
    await page.click('#hideDone');
    assert.deepEqual(await names(page), ['src', 'b.js', 'README.md']);
  }));

  test('pasting paths', () => use(owner(), {}, async (page) => {
    await page.click('#bulkBtn');
    await page.click('#bulkInput');
    await page.type('docs/\nsrc/ui/Button.js');
    await page.click('#bulkDialog button[value="ok"]');
    await page.waitFor(() => fake.tables.items.length === 7);
    assert.ok((await names(page)).includes('Button.js'));
  }));

  test('text typed by users is never run as HTML', () => use(owner(
    { name: '<img src=x onerror="window.hacked=1">', notepad_blocks: [{ id: '1', type: 'p', html: 'ok<img src=x onerror="window.hacked=1"><script>window.hacked=1</script>' }] },
    { items: [{ id: 'x', project_id: PROJECT, type: 'file', name: '<img src=x onerror="window.hacked=1">', description: '<b>hi</b>' }] },
  ), {}, async (page) => {
    await page.click('.row[data-id="x"] .row-name');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await page.eval(() => window.hacked), undefined);
    assert.equal(await page.eval(() => document.querySelectorAll('#workspace img, #projectSelect img').length), 0);
  }));

  test('creating a share link, then turning it off', () => use(owner(), {}, async (page) => {
    await page.click('#settingsBtn');
    await page.click('#shareProjectBtn');
    await page.click('#shareBody button', { text: 'Create link' });
    const url = await page.eval(() => document.querySelector('.share-url').value);
    const token = await page.waitFor((id) => fake.project(id).share_token, PROJECT);
    assert.equal(url, `${page.origin}/?share=${token}`);
    await page.click('#shareBody button', { text: 'Stop sharing' });
    await page.waitFor((id) => fake.project(id).share_token === null, PROJECT);
  }));

  test('a failed save tells the user', () => use(owner({}, { fail: [['items.update', 1]] }), {}, async (page) => {
    await page.click('.row[data-id="b"] .row-name');
    await page.click('#descInput');
    await page.type('x');
    await page.waitFor(() => document.querySelector('#toast').innerText.includes('Couldn’t save your change'));
  }));

  test('if loading fails, "Try again" works', () => use(owner({}, { fail: [['projects.select', 1]] }), {}, async (page) => {
    assert.equal(await page.text('#welcomeTitle'), 'Couldn’t load your projects');
    await page.click('#welcomeActions button', { text: 'Try again' });
    await page.waitFor(() => document.querySelector('.summary-title')?.innerText === 'Site');
  }));

  test('signing out saves pending edits and clears the screen', () => use(owner(), {}, async (page) => {
    await page.click('.row[data-id="b"] .row-name');
    await page.click('#descInput');
    await page.type('last words');
    await page.click('#accountBtn');
    await page.click('#signOutBtn');
    await page.waitFor(() => document.querySelector('#welcomeTitle').checkVisibility());
    assert.equal(await page.eval(() => fake.item('b').description), 'last words');
    assert.equal(await page.eval(() => Store.projects().length), 0);
  }));

  test('projects from before accounts can be moved to the account', () => use({ user: USER }, {
    storage: { 'projectplanner.v1': JSON.stringify({ projects: [{ id: 'old', name: 'Old plan' }], items: { i: { id: 'i', projectId: 'old', parentId: null, type: 'file', name: 'f.txt' } } }) },
  }, async (page) => {
    await page.click('#legacyMoveBtn');
    await page.waitFor(() => fake.tables.projects[0]?.name === 'Old plan' && fake.tables.items.length === 1);
    assert.equal(await page.visible('#legacyBanner'), false);
  }));

  test('file icons follow the extension', () => use(owner(), {}, async (page) => {
    const types = await page.eval(() => ['x.js', 'song.WAV', 'b.zip', 'noext'].map((n) => FileTypes.detect(n)));
    assert.deepEqual(types, ['code', 'audio', 'archive', 'other']);
  }));
});
