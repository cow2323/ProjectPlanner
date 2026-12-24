// Accounts, share links and private headings: nothing is lost, shown or reported done too early.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasChrome, browserSuite } from '../helpers/browser.js';
import { owner, section, PROJECT, TOKEN, USER } from '../helpers/samples.js';
import { stored, putCaret, caret, elsewhere } from '../helpers/editor.js';

const skip = hasChrome ? false : 'Google Chrome is not installed';
const use = browserSuite({ after });
const BO = { id: 'u2', email: 'bo@example.com', user_metadata: { full_name: 'Bo' } };
const toast = (page) => {
  // Returns the latest message at the bottom of the screen.
  return page.text('#toast');
};
const asked = (page) => {
  // Waits until a confirmation question is open.
  return page.until(() => document.querySelector('#confirmDialog').open);
};

describe('signing out or switching account while projects load', { skip }, () => {
  for (const [who, next, title] of [['signing out', null, /Plan your/], ['switching account', BO, /first project/]]) {
    for (const fails of [false, true]) {
      test(`${who}, and then loading ${fails ? 'fails' : 'succeeds'}`, () => use(owner({ owner_id: USER.id }), {}, async (page) => {
        await page.eval(() => fake.setUser(null));
        await page.until(() => document.querySelector('#welcomeTitle').innerText.startsWith('Plan your'));
        const loads = await page.eval((ana, fail) => {
          const n = fake.count('projects.select');
          fake.hold('projects.select');
          if (fail) fake.fail('projects.select');
          fake.setUser(ana);
          return n;
        }, USER, fails);
        await page.until((n) => fake.count('projects.select') > n, loads);
        await page.eval((user) => fake.setUser(user), next);
        await page.until((start) => new RegExp(start).test(document.querySelector('#welcomeTitle').innerText), title.source);
        await page.eval(() => fake.release('projects.select')); // now the first user's reply arrives
        await page.skip(1000);
        assert.match(await page.text('#welcomeTitle'), title);
        assert.equal(await page.visible('#workspace'), false);
        assert.equal(await page.eval(() => Store.projects().length), 0);
      }));
    }
  }
});

describe('moving projects from before accounts', { skip }, () => {
  const legacy = { storage: { 'projectplanner.v1': JSON.stringify({ projects: [{ id: 'old', name: 'Old plan' }], items: { i: { id: 'i', projectId: 'old', parentId: null, type: 'file', name: 'f.txt' } } }) } };
  const inBrowser = (page) => {
    // Tells whether the old projects are still offered, and whether they are kept as a moved backup.
    return page.eval(() => ['', '.moved-backup'].map((end) => localStorage.getItem(`projectplanner.v1${end}`) !== null));
  };

  test('says "Moved" only once saved, and a second click copies nothing', () => use({ user: USER, fail: [['projects.insert', 4]] }, legacy, async (page) => {
    await page.click('#legacyMoveBtn');
    await page.eval(() => document.querySelector('#legacyMoveBtn').click());
    await page.until(() => /aren’t all saved/.test(document.querySelector('#legacyText').innerText));
    assert.equal(await page.visible('#legacyText'), true);
    assert.equal(await page.eval(() => fake.tables.projects.length), 0);
    assert.deepEqual(await inBrowser(page), [true, false]);
    assert.doesNotMatch(await toast(page), /^Moved/);
    await page.eval(() => document.querySelector('#legacyMoveBtn').click());
    const names = await page.until(() => /^Moved 1 project /.test(document.querySelector('#toast').innerText) && fake.tables.projects.map((p) => p.name));
    assert.deepEqual(names, ['Old plan']);
    assert.equal(await page.eval(() => fake.tables.items.length), 1);
    assert.deepEqual(await inBrowser(page), [false, true]);
    assert.equal(await page.visible('#legacyBanner'), false);
  }));

  test('signing out before it is saved keeps the projects in this browser', () => use({ user: USER, fail: [['projects.insert', 99]] }, legacy, async (page) => {
    await page.click('#legacyMoveBtn');
    await page.until(() => fake.count('projects.insert') > 0);
    await page.eval(() => fake.setUser(null));
    await page.skip(10000);
    assert.deepEqual(await inBrowser(page), [true, false]);
    assert.equal(await page.visible('#legacyBanner'), false);
    await page.eval((user) => fake.setUser(user), USER);
    await page.until(() => document.querySelector('#legacyBanner').checkVisibility() && /Old plan/.test(document.querySelector('#legacyText').innerText));
  }));
});

describe('signing out with unsaved changes', { skip }, () => {

  test('asks first: cancel keeps everything, confirm signs out', () => use(owner({}, { fail: [['items.update', 99]] }), {}, async (page) => {
    await page.click('.row[data-id="b"] .row-name');
    await page.click('#descInput');
    await page.type('x');
    const signOut = async (answer) => {
      // Chooses "Sign out" and answers the question.
      await page.click('#accountBtn');
      await page.click('#signOutBtn');
      await asked(page);
      assert.match(await page.text('#confirmTitle'), /Sign out without saving/);
      await page.click(`#confirmDialog ${answer}`);
      await page.waitFor(() => !document.querySelector('#confirmDialog').open);
      await page.skip(100);
    };
    await signOut('[data-close]');
    assert.deepEqual(await page.eval(() => [!!fake.user, Store.item('b').description, Store.hasUnsaved()]), [true, 'x', true]);
    await signOut('#confirmOk');
    await page.until(() => !fake.user && document.querySelector('#welcomeTitle').checkVisibility());
  }));
});

describe('removing a private heading', { skip }, () => {
  const seed = (above, title = 'Mine', text = 'secret') => {
    // Builds a notepad with a private section below another section.
    return owner({ share_token: TOKEN, notepad_blocks: [...section(above, 'edit'), { id: 'h2', type: 'h', html: title, share: 'private' }, { id: 's', type: 'p', html: text }] });
  };

  test('asks first when visitors would see its lines, whichever way it is removed', () => use(seed('anyone'), {}, async (page) => {
    const remove = {
      Backspace: () => page.press('Backspace'),
      'heading button': () => page.click('.np-tool[data-tool="h"]'),
      'to-do button': () => page.click('.np-tool[data-tool="todo"]'),
    };
    for (const [how, act] of Object.entries(remove)) {
      await putCaret(page, 2, 0);
      await act();
      await asked(page);
      await page.click('#confirmDialog [data-close]');
      await page.waitFor(() => !document.querySelector('#confirmDialog').open);
      await page.skip(2000);
      assert.deepEqual(await page.eval((id) => [Store.activeProject(), fake.project(id)].map((p) => (p.notepadBlocks || p.notepad_blocks)[2].type), PROJECT), ['h', 'h'], how);
      assert.deepEqual(await caret(page), ['Mine', 0], how);
    }
  }));

  test('confirming removes it and keeps what a visitor changed meanwhile', () => use(seed('link'), {}, async (page) => {
    await putCaret(page, 2, 0);
    await page.press('Backspace');
    await asked(page);
    await elsewhere(page, "(b) => { b[1].html = 'from a visitor'; }");
    await page.skip(100);
    await page.click('#confirmOk');
    await page.until((id) => fake.project(id).notepad_blocks[2].type === 'p', PROJECT);
    assert.deepEqual(await stored(page), ['Team notes', 'from a visitor', 'Mine', 'secret']);
    assert.deepEqual(await caret(page), ['Mine', 0]);
  }));

  for (const [why, ...args] of [['the section above is private too', 'private'], ['the section is empty', 'anyone', '', '']]) {
    test(`does not ask when ${why}`, () => use(seed(...args), {}, async (page) => {
      await putCaret(page, 2, 0);
      await page.press('Backspace');
      assert.equal(await page.eval(() => document.querySelector('#confirmDialog').open), false);
      await page.until((id) => fake.project(id).notepad_blocks[2].type === 'p', PROJECT);
    }));
  }
});

describe('switching a share link on and off', { skip }, () => {
  const press = async (page, button) => {
    // Opens the share dialog and clicks one of its buttons.
    await page.click('#settingsBtn');
    await page.click('#shareProjectBtn');
    await page.click('#shareBody button', { text: button });
  };
  const token = (page) => {
    // Returns the share token in the database.
    return page.eval((id) => fake.project(id).share_token, PROJECT);
  };
  const untilOff = (page) => {
    // Waits for the message that the link is off, and returns the token in the database at that moment.
    return page.until((id) => /^Link turned off/.test(document.querySelector('#toast').innerText) && { token: fake.project(id).share_token }, PROJECT);
  };

  test('while saves fail, it says the link still works until it is really off', () => use(owner({ share_token: TOKEN }, { fail: [['projects.update', 4]] }), {}, async (page) => {
    await press(page, 'Stop sharing');
    assert.match(await page.text('#shareBody'), /Turning the link off/);
    assert.equal(await page.visible('.shared-pill'), true);
    await page.until(() => /The link still works/.test(document.querySelector('#shareBody').innerText));
    assert.match(await toast(page), /isn’t turned off yet/);
    assert.equal(await token(page), TOKEN);
    assert.deepEqual(await untilOff(page), { token: null });
    assert.match(await page.text('#shareBody'), /Create link/);
    assert.equal(await page.visible('.shared-pill'), false);
  }));

  test('turning it off is confirmed even if another change is refused', () => use(owner({ share_token: TOKEN }), {}, async (page) => {
    await page.eval(() => { fake.fail('items.update', 99, { message: 'value too long', code: '22001', status: 400 }); Store.updateItem('b', { name: 'zz' }); });
    await page.until(() => fake.count('items.update') > 0);
    await press(page, 'Stop sharing');
    assert.deepEqual(await untilOff(page), { token: null });
    assert.equal(await page.eval(() => Store.hasUnsaved()), true);
  }));

  test('a new link can be copied only once it works', () => use(owner({}, { fail: [['projects.update', 2]] }), {}, async (page) => {
    await press(page, 'Create link');
    const copyDisabled = () => {
      // Tells whether the Copy button is switched off, or null if there is none.
      return page.eval(() => [...document.querySelectorAll('#shareBody button')].find((b) => b.innerText === 'Copy')?.disabled ?? null);
    };
    assert.match(await page.text('#shareBody'), /Saving the link/);
    assert.equal(await copyDisabled(), true);
    assert.equal(await token(page), null);
    const now = await page.until((id) => {
      const copy = [...document.querySelectorAll('#shareBody button')].find((b) => b.innerText === 'Copy');
      return copy && !copy.disabled && { token: fake.project(id).share_token, url: document.querySelector('.share-url').value };
    }, PROJECT);
    assert.ok(now.token);
    assert.ok(now.url.endsWith(`?share=${now.token}`));
  }));
});
