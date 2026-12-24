// Two people in one notepad: the cursor and text survive, and private lines stay private.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasChrome, browserSuite } from '../helpers/browser.js';
import { owner, visitor, section, LINK, PROJECT, TOKEN } from '../helpers/samples.js';
import { lines, stored, untilStored, onScreen, untilOnScreen, putCaret, caret, elsewhere, duringNext } from '../helpers/editor.js';

const skip = hasChrome ? false : 'Google Chrome is not installed';
const use = browserSuite({ after });
const pad = () => section('anyone', 'edit', lines('one', 'two', 'three'));
const mixedEdits = `(b) => {
  b[2].html = 'TWO';                                   // edits a line,
  b.splice(1, 0, { id: 'n', type: 'p', html: 'new' }); // adds one above the cursor
  b.splice(4, 1);                                      // and deletes the last one
}`;

// "first" is the editable line that says "one": the owner's heading is editable too.
for (const { who, seed, options, first, saveOp } of [
  { who: 'owner', seed: () => owner({ share_token: TOKEN, notepad_blocks: pad() }), options: {}, first: 1, saveOp: 'projects.update' },
  { who: 'visitor', seed: () => visitor(pad()), options: { ...LINK, storage: { 'projectplanner.tickName': 'Vi' } }, first: 0, saveOp: 'rpc.save_shared_section' },
]) {
  describe(`cursor and text while others edit (${who})`, { skip }, () => {
    test('lines added, edited and deleted elsewhere appear around the cursor', () => use(seed(), options, async (page) => {
      await putCaret(page, first, 2);
      await elsewhere(page, mixedEdits);
      await untilOnScreen(page, 'TWO');
      assert.deepEqual(await caret(page), ['one', 2]);
      assert.deepEqual((await onScreen(page)).slice(-3), ['new', 'one', 'TWO']);
      await page.type('!');
      await untilStored(page, 'on!e');
      await page.skip(5000);
      assert.deepEqual(await stored(page), ['Team notes', 'new', 'on!e', 'TWO']);
    }));

    test('the line with the cursor is changed elsewhere', () => use(seed(), options, async (page) => {
      await putCaret(page, first, 2);
      await elsewhere(page, "(b) => { b[1].html = 'zero <b>one</b>'; }");
      await untilOnScreen(page, 'zero one');
      assert.deepEqual(await caret(page), ['one', 2]);
      await page.type('!');
      await untilStored(page, 'zero <b>on!e</b>');
    }));

    test('the line with the cursor is deleted elsewhere', () => use(seed(), options, async (page) => {
      await putCaret(page, first + 1, 1);
      await elsewhere(page, '(b) => { b.splice(2, 1); }');
      await page.until(() => ![...document.querySelectorAll('.np-text')].some((e) => e.textContent === 'two'));
      // It goes to the end of the line above, and typing goes on there.
      assert.equal(await page.eval(() => document.activeElement.textContent), 'one');
      await page.type('!');
      await untilStored(page, 'one!');
    }));

    test('someone adds a line during a save, while typing goes on', () => use(seed(), options, async (page) => {
      await putCaret(page, first, 3);
      await duringNext(page, saveOp, { id: 'z', type: 'p', html: 'theirs' });
      await page.press('Enter');
      await page.type('mine');
      await untilStored(page, 'mine');
      await page.type('+');
      await untilStored(page, 'mine+');
      assert.deepEqual(await stored(page), ['Team notes', 'one', 'mine+', 'two', 'three', 'theirs']);
      await untilOnScreen(page, 'theirs');
      assert.deepEqual(await caret(page), ['mine+', 5]);
    }));

    test('an unsaved new line and changes from elsewhere are both kept', () => use(seed(), options, async (page) => {
      await putCaret(page, first, 0);
      await page.press('Enter');
      await elsewhere(page, mixedEdits);
      await untilStored(page, '');
      await page.skip(5000);
      assert.deepEqual((await stored(page)).sort(), ['Team notes', '', 'new', 'one', 'TWO'].sort());
    }));
  });
}

describe('private lines from another tab', { skip }, () => {
  const SECRET = { id: 'secret', type: 'p', html: 'SECRET' };
  const mixed = [
    { id: 'S', type: 'h', html: 'Shared', share: 'anyone', access: 'edit' }, { id: 's', type: 'p', html: 's' },
    { id: 'A', type: 'h', html: 'Private', share: 'private' }, { id: 'p', type: 'p', html: 'p' },
  ];
  const visitorSees = (page) => {
    // Returns the lines the share link shows.
    return page.eval(async (t) => (await Backend.fetchShared(t)).project.sharedNotepad.map((b) => b.html), TOKEN);
  };

  test('a section shared from its badge stays private if it holds a line not seen yet', () => use(owner({ share_token: TOKEN, notepad_blocks: mixed }), {}, async (page) => {
    await duringNext(page, 'projects.update', SECRET);
    const share = async () => {
      // Shares the private section with its badge.
      await page.click('.np-share-private');
      await page.click('.np-share-opt', { text: 'Share with anyone' });
    };
    await share();
    await untilStored(page, 'SECRET');
    await untilOnScreen(page, 'SECRET');
    assert.deepEqual(await visitorSees(page), ['Shared', 's']);
    assert.equal(await page.visible('.np-share-private'), true, 'the badge shows it is still private');
    await share();
    await page.until((id) => fake.project(id).notepad_blocks[2].share === 'anyone', PROJECT);
    assert.deepEqual(await visitorSees(page), ['Shared', 's', 'Private', 'p', 'SECRET']);
  }));

  test('a private section deleted here comes back for a line not seen yet, without moving the cursor', () => use(owner({ share_token: TOKEN, notepad_blocks: mixed }), {}, async (page) => {
    await putCaret(page, 1, 1);
    await duringNext(page, 'projects.update', SECRET);
    await page.eval((id) => Store.setNotepad(id, Store.activeProject().notepadBlocks.slice(0, 2)), PROJECT);
    await page.type('!');
    await untilStored(page, 's!');
    await untilOnScreen(page, 'SECRET');
    assert.deepEqual(await visitorSees(page), ['Shared', 's!']);
    assert.deepEqual(await onScreen(page), ['Shared', 's!', 'Private', 'SECRET']);
    assert.deepEqual(await caret(page), ['s!', 2]);
  }));
});
