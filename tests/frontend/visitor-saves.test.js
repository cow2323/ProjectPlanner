// A visitor's text is never lost when it can't be saved, and email addresses are never shown as names.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasChrome, browserSuite } from '../helpers/browser.js';
import { owner, visitor, section, LINK, PROJECT, TOKEN, USER } from '../helpers/samples.js';
import { lines, stored, untilStored, onScreen, putCaret, caret, elsewhere, closeWarns, untilNoWarning } from '../helpers/editor.js';

const skip = hasChrome ? false : 'Google Chrome is not installed';
const use = browserSuite({ after });
const SAVE = 'rpc.save_shared_section';
const NAMED = { ...LINK, storage: { 'projectplanner.tickName': 'Vi' } };
const shared = (share = 'anyone', extra = {}) => {
  // Builds the page of a visitor with one shared section of three lines.
  return visitor(section(share, 'edit', lines('one', 'two', 'three')), extra);
};
const toastSays = (page, text) => {
  // Waits until the message at the bottom of the screen contains this text.
  return page.until((t) => document.querySelector('#toast').innerText.includes(t), text);
};
const untilUnsaved = (page) => {
  // Waits until the page says that an edit can't be saved.
  return page.until(() => !!document.querySelector('.np-unsaved'));
};
const saveCount = (page) => {
  // Counts the save requests so far.
  return page.eval((op) => fake.count(op), SAVE);
};

describe('saving through a share link', { skip }, () => {

  test('failed saves keep the text and are tried again', () => use(shared('anyone', { fail: [[SAVE, 3]] }), NAMED, async (page) => {
    await putCaret(page, 0, 3);
    await page.type('!');
    await toastSays(page, 'Trying again');
    assert.equal((await onScreen(page))[0], 'one!');
    assert.equal((await stored(page))[1], 'one');
    assert.equal(await closeWarns(page), true);
    await page.type('?');
    await untilStored(page, 'one!?');
    await untilNoWarning(page);
    assert.deepEqual(await caret(page), ['one!?', 5]);
  }));

  test('a save whose reply is lost does not add the text twice', () => use(shared(), NAMED, async (page) => {
    await page.eval((op) => fake.loseReply(op), SAVE);
    await putCaret(page, 0, 3);
    await page.press('Enter');
    await page.type('x');
    await toastSays(page, 'Trying again');
    await untilNoWarning(page);
    assert.deepEqual(await stored(page), ['Team notes', 'one', 'x', 'two', 'three']);
    assert.deepEqual(await onScreen(page), ['one', 'x', 'two', 'three']);
  }));

  test('closing the page right after typing warns and sends the text at once', () => use(shared(), NAMED, async (page) => {
    assert.equal(await closeWarns(page), false, 'nothing to lose yet');
    await putCaret(page, 0, 3);
    await page.type('!');
    assert.equal(await closeWarns(page), true);
    await page.skip(100); // much less than the pause in typing it normally waits for
    assert.equal((await stored(page))[1], 'one!');
  }));

  test('a section unshared while typing keeps the text and saves it once shared again', () => use(shared(), NAMED, async (page) => {
    await putCaret(page, 0, 3);
    await page.type('!');
    await page.eval((id) => { const p = fake.project(id); p.notepad_blocks[0].share = 'private'; p.notepad_rev++; }, PROJECT);
    await untilUnsaved(page);
    assert.ok((await onScreen(page)).includes('one!'));
    assert.equal((await stored(page))[1], 'one');
    assert.equal(await closeWarns(page), true);
    await elsewhere(page, "(b) => { b[0].share = 'anyone'; }");
    await untilStored(page, 'one!');
    await page.until(() => !document.querySelector('.np-unsaved') && !!document.querySelector('.np-text[contenteditable]'));
  }));

  test('a link switched off while typing keeps the text until the visitor discards it', () => use(shared(), NAMED, async (page) => {
    await putCaret(page, 0, 3);
    await page.type('!');
    await page.eval((id) => { fake.project(id).share_token = null; }, PROJECT);
    await untilUnsaved(page);
    assert.equal((await onScreen(page))[0], 'one!');
    assert.equal(await closeWarns(page), true);
    await page.click('.np-unsaved button', { text: 'Discard' });
    assert.equal(await page.visible('.np-unsaved'), false);
    assert.equal((await onScreen(page))[0], 'one');
    assert.equal(await closeWarns(page), false);
  }));

  test('an edit the database refuses is not sent again until it changes', () => use(shared(), NAMED, async (page) => {
    await page.eval((op) => fake.fail(op, 1, { message: 'That section is too long.', code: 'P0001', status: 400 }), SAVE);
    await putCaret(page, 0, 3);
    await page.type('!');
    await untilUnsaved(page);
    assert.match(await page.text('.np-unsaved'), /too long/);
    await page.skip(60000);
    assert.equal(await saveCount(page), 1);
    assert.deepEqual(await caret(page), ['one!', 4]);
    await page.type('?');
    await untilStored(page, 'one!?');
    await page.until(() => !document.querySelector('.np-unsaved'));
  }));

  for (const [what, error] of [['an expired login', { message: 'JWT expired', code: 'PGRST301', status: 401 }], ['no reply', {}]]) {
    test(`after ${what} the save is tried again by itself`, () => use(shared('link', { user: USER }), LINK, async (page) => {
      await page.eval((op, e) => fake.fail(op, 1, e), SAVE, error);
      await putCaret(page, 0, 3);
      await page.type('!');
      await untilStored(page, 'one!');
      assert.equal(await saveCount(page), 2);
      assert.equal(await page.visible('.np-unsaved'), false);
    }));
  }

  test('hearing about the same login again changes nothing; a new login keeps the text', () => use(shared('link', { user: USER }), LINK, async (page) => {
    await putCaret(page, 0, 3);
    await page.type('!');
    await page.eval(() => { window.before = document.activeElement; fake.setUser({ ...fake.user }); });
    await page.skip(50);
    assert.equal(await page.eval(() => document.activeElement === window.before && window.before.isConnected), true);
    await page.type('?');
    await page.eval(() => fake.setUser({ id: 'u2', email: 'bo@example.com', user_metadata: {} }));
    await page.skip(50);
    await page.type('#');
    await untilStored(page, 'one!?#');
  }));
});

describe('email addresses as names', { skip }, () => {
  const noName = { id: 'u2', email: 'bo@example.com', user_metadata: {} };
  const emails = (share) => {
    // Builds a shared section that still has emails stored as names.
    return [{ ...section(share, 'edit')[0], editedBy: 'x@example.com' }, { id: 't', type: 'todo', html: 'a', done: true, doneBy: 'x@example.com' }, { id: 'u', type: 'todo', html: 'b', done: false }];
  };

  test('a visitor sees none, and none is filled in or accepted as a typed name', () => use(
    visitor(emails('anyone'), { user: noName, showEmails: true }), LINK, async (page) => {
      assert.equal(await page.eval(() => document.querySelector('.np-name input').value), '');
      assert.match(await page.text('#details'), /Edited by Someone/);
      assert.doesNotMatch(await page.eval(() => document.querySelector('#details').innerText), /@/);
      await page.click('.np-name input');
      await page.type('bo@example.com');
      await page.press('Enter');
      await toastSays(page, 'not an email address');
      assert.equal(await page.eval(() => localStorage.getItem('projectplanner.tickName')), null);
      assert.equal(await page.eval(() => document.querySelectorAll('.np-section [contenteditable]').length), 0);
    }));

  test('a name stored in this browser is ignored if it is an email', () => use(
    visitor(emails('anyone')), { ...LINK, storage: { 'projectplanner.tickName': 'bo@example.com' } }, async (page) => {
      assert.equal(await page.eval(() => document.querySelector('.np-name input').value), '');
    }));

  test('a logged-in visitor without a name ticks as "Someone"', () => use(visitor(emails('link'), { user: noName, showEmails: true }), LINK, async (page) => {
    await page.eval(() => document.querySelectorAll('.np-check')[1].click());
    const sent = await page.until((op) => fake.log.find((r) => r.op === op)?.body, SAVE);
    assert.equal(sent.new_blocks[1].doneBy, 'Someone');
    assert.equal(sent.editor_name, null);
    assert.doesNotMatch(await page.eval(() => document.querySelector('#details').innerText), /@/);
  }));

  test('an owner without a name ticks as "Owner", and sees no emails either', () => use(
    { ...owner({ share_token: TOKEN, notepad_blocks: emails('anyone') }), user: noName }, {}, async (page) => {
      assert.doesNotMatch(await page.eval(() => document.querySelector('#details').innerText), /@/);
      await page.eval(() => document.querySelectorAll('.np-check')[1].click());
      assert.equal(await page.until((id) => fake.project(id).notepad_blocks[2].doneBy, PROJECT), 'Owner');
    }));
});
