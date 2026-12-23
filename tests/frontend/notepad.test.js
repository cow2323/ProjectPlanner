// The notepad editor, and what people see and do through a share link.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasChrome, browserSuite } from '../helpers/browser.js';
import { owner, visitor, section, LINK, PROJECT, TOKEN, USER } from '../helpers/samples.js';

const skip = hasChrome ? false : 'Google Chrome is not installed';

describe('notepad (owner)', { skip }, () => {
  const use = browserSuite({ before, after });

  test('typing shortcuts make headings and to-dos, and the page is saved', () => use(owner(), {}, async (page) => {
    await page.click('.np-text');
    for (const ch of '# Plan') await page.type(ch);
    await page.press('Enter');
    for (const ch of '[] Ship it') await page.type(ch);
    await page.waitFor((id) => fake.project(id).notepad_blocks.length === 2 && fake.project(id).notepad_blocks[1].html === 'Ship it', PROJECT);
    const blocks = await page.eval((id) => fake.project(id).notepad_blocks, PROJECT);
    assert.deepEqual(blocks.map((b) => [b.type, b.html, b.share]), [['h', 'Plan', 'private'], ['todo', 'Ship it', undefined]]);
  }));

  test('sharing a section from its badge', () => use(owner({ share_token: TOKEN, notepad_blocks: section('private') }), {}, async (page) => {
    await page.click('.np-share');
    await page.click('.np-share-opt', { text: 'Share with anyone' });
    await page.click('.np-share');
    await page.click('.np-share-menu .chip', { text: 'Can view' });
    await page.waitFor((id) => { const h = fake.project(id).notepad_blocks[0]; return h.share === 'anyone' && h.access === 'view'; }, PROJECT);
    assert.match(await page.text('.np-share-label'), /can view/);
  }));

  test('old notes and to-dos are converted to the new notepad', () => use(owner({ notes: 'hello', todos: [{ id: 't', text: 'buy <milk>', done: true }] }), {}, async (page) => {
    assert.deepEqual(await page.texts('.np-text'), ['buy <milk>', 'hello']);
  }));

  test("a visitor's edit appears for the owner", () => use(owner({ share_token: TOKEN, notepad_blocks: section('anyone', 'edit') }), {}, async (page) => {
    await page.eval((id) => {
      const p = fake.project(id);
      p.notepad_blocks[1].html = 'from a visitor';
      p.notepad_rev++;
      document.dispatchEvent(new Event('visibilitychange')); // checks for changes straight away
    }, PROJECT);
    await page.waitFor(() => document.querySelectorAll('.np-text')[1].innerText === 'from a visitor');
  }));
});

describe('share link (visitor)', { skip }, () => {
  const use = browserSuite({ before, after });

  test('shows the project read-only', () => use(visitor([{ id: 'x', type: 'p', html: 'secret' }]), LINK, async (page) => {
    assert.equal((await page.texts('#tree .row-name')).length, 4);
    assert.match(await page.text('#sharedBannerText'), /It’s read-only/);
    for (const sel of ['#addFileBtn', '#addDirBtn', '#settingsBtn', '#newProjectBtn']) assert.equal(await page.visible(sel), false, sel);
    await page.click('.row[data-id="a"] .row-name');
    assert.equal(await page.eval(() => document.querySelectorAll('#details input, #details textarea').length), 0);
    assert.doesNotMatch(await page.eval(() => document.body.innerText), /secret/);
  }));

  test('a dead or malformed link says so', async () => {
    for (const search of ['?share=33333333-3333-4333-8333-333333333333', '?share=nonsense']) {
      await use({}, { search }, async (page) => assert.equal(await page.text('#welcomeTitle'), 'This link doesn’t work'));
    }
  });

  test('"anyone" sections can be edited after typing a name', () => use(visitor(section('anyone', 'edit')), LINK, async (page) => {
    assert.match(await page.text('#sharedBannerText'), /can be edited/);
    assert.equal(await page.eval(() => document.querySelectorAll('.np-section [contenteditable]').length), 0);
    await page.click('.np-name input');
    await page.type('Vi');
    await page.press('Enter');
    await page.click('.np-section [contenteditable]');
    await page.type('!');
    const h = await page.waitFor((id) => { const b = fake.project(id).notepad_blocks; return b[1].html.includes('!') && b[0]; }, PROJECT);
    assert.equal(h.editedBy, 'Vi');
  }));

  test('two people editing at once both keep their changes', () => use(
    visitor(section('anyone', 'edit', [{ id: 'l1', type: 'p', html: 'one' }, { id: 'l2', type: 'p', html: 'two' }])),
    { ...LINK, storage: { 'projectplanner.tickName': 'Vi' } }, async (page) => {
      await page.eval((id) => fake.before('rpc.save_shared_section', () => {
        fake.project(id).notepad_blocks[2].html = 'two (Bo)';
        fake.project(id).notepad_rev++;
      }), PROJECT);
      await page.click('.np-section [contenteditable]');
      await page.type('!');
      await page.waitFor((id) => fake.project(id).notepad_blocks[1].html.includes('!'), PROJECT);
      assert.equal(await page.eval((id) => fake.project(id).notepad_blocks[2].html, PROJECT), 'two (Bo)');
    }));

  test('"People with link" sections ask for login to edit', async () => {
    await use(visitor(section('link', 'edit')), LINK, async (page) => {
      assert.match(await page.text('.np-section'), /Log in to edit this section/);
      assert.equal(await page.eval(() => document.querySelectorAll('.np-section [contenteditable]').length), 0);
    });
    await use(visitor(section('link', 'edit'), { user: USER }), LINK, async (page) => {
      assert.equal(await page.eval(() => document.querySelectorAll('.np-section [contenteditable]').length), 1);
    });
  });

  test('"Can view" sections cannot be edited', () => use(visitor(section('anyone', 'view')), LINK, async (page) => {
    assert.match(await page.text('.np-section'), /View only/);
    assert.equal(await page.eval(() => document.querySelectorAll('.np-section [contenteditable]').length), 0);
  }));
});
