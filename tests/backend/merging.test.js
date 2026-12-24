// Merging notepad edits made at the same time: nothing is lost, private lines stay private, and undo is exact.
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
const heading = (id, share) => {
  // Builds a heading with its sharing.
  return { id, type: 'h', html: id, share, ...(share === 'private' ? {} : { access: 'edit' }) };
};
const show = (blocks) => {
  // Writes a page as one line of text, such as "[S anyone] s [A private] p".
  return blocks.map((b) => (b.type === 'h' ? `[${b.html} ${b.share}]` : b.html)).join(' ');
};
const databaseOrder = (blocks) => {
  // Returns the same lines with their fields in another order, as the database does.
  return blocks.map((b) => Object.fromEntries(Object.entries(b).reverse()));
};

const open = async (blocks, project = {}) => {
  // Opens a shared project with these notepad lines as its owner, with shortcuts for this file.
  const app = loadDataLayer({
    user: { id: 'u1', email: 'a@example.com' },
    projects: [{ id: P, name: 'Site', share_token: TOKEN, notepad_blocks: blocks, notepad_rev: 1, ...project }],
  });
  await eventually(() => app.Backend.userId());
  await app.open();
  const row = app.fake.project(P);
  return Object.assign(app, {
    page: () => {
      // Returns the lines on the owner's screen.
      return plain(app.Store.projects()[0].notepadBlocks);
    },
    edit: (next, options = { coalesce: false }) => {
      // Changes the owner's page.
      return app.Store.setNotepad(P, plain(next), options);
    },
    elsewhere: (next) => {
      // Saves a newer page from another tab, which this one has not seen.
      row.notepad_blocks = plain(next);
      row.notepad_rev++;
    },
    refresh: () => {
      // Loads the newest page from the database, like polling does.
      return app.Store.refreshNotepad(P, plain(row.notepad_blocks), row.notepad_rev);
    },
    visitorSees: async () => {
      // Returns what the share link shows.
      return show((await app.Backend.fetchShared(TOKEN)).project.sharedNotepad);
    },
  });
};

const [S, s, A, p] = [heading('S', 'anyone'), line('s'), heading('A', 'private'), line('p')];
const BASE = [S, s, A, p];
const UNSEEN = line('NEW');
const X = heading('X', 'anyone');

test("other people's lines stay in their own section", async () => {
  const { Store } = loadDataLayer();
  const merge = (base, mine, theirs) => {
    // Merges my page with theirs and lists the result.
    return show(Store.mergeBlocks(base, mine, theirs));
  };
  const top = line('top');
  assert.equal(merge([A, p, S, s], [top, A, p, S, s], [A, p, UNSEEN, S, s]), 'top [A private] p NEW [S anyone] s');
  assert.equal(merge(BASE, [top, ...BASE], [S, s, UNSEEN, A, p]), 'top [S anyone] s NEW [A private] p');
  assert.equal(merge([A, p, line('p2'), S, s], [A, p, line('p2'), UNSEEN, S, s], [A, S, s]), '[A private] NEW [S anyone] s', 'the lines above it were deleted');
});

test('the order in which the database returns fields does not count as an edit', () => {
  const { Store } = loadDataLayer();
  const theirs = databaseOrder([S, A, p]); // they deleted "s"
  assert.equal(show(Store.mergeBlocks(databaseOrder(BASE), [...BASE, line('mine')], theirs)), '[S anyone] [A private] p mine');
});

// Each change by the owner, and what is left of it if another tab added a line to private section A.
const KEPT = '[S anyone] s [A private] p NEW';
const CHANGES = [
  ['private heading turned into text', [S, s, line('A'), p], KEPT, '[S anyone] s'],
  ['private heading shared', [S, s, heading('A', 'anyone'), p], KEPT, '[S anyone] s'],
  ['private heading deleted, its line kept', [S, s, p], KEPT, '[S anyone] s'],
  ['whole private section deleted', [S, s], '[S anyone] s [A private] NEW', '[S anyone] s'],
  ['shared heading added above private lines', [S, s, A, X, p], '[S anyone] s [A private] [X private] p NEW', '[S anyone] s'],
  ['shared heading added at the end', [S, s, A, p, X], '[S anyone] s [A private] p NEW [X anyone]', '[S anyone] s [X anyone]'],
];

for (const [what, mine, held, visible] of CHANGES) {
  test(`${what}: exact when nobody else edited, also undo and redo`, async () => {
    const app = await open(BASE);
    app.edit(mine);
    await app.saved();
    assert.deepEqual(plain(app.fake.project(P).notepad_blocks), plain(mine));
    app.Store.undo();
    assert.deepEqual(app.page(), plain(BASE));
    app.Store.redo();
    assert.deepEqual(app.page(), plain(mine));
    app.Store.undo();
    await app.saved();
    assert.deepEqual(plain(app.fake.project(P).notepad_blocks), plain(BASE));
  });

  test(`${what}: a private line this tab never had stays hidden and is not lost`, async () => {
    const theirs = [...BASE, UNSEEN];
    const app = await open(BASE);
    assert.equal(show(app.Store.mergeBlocks(databaseOrder(BASE), mine, databaseOrder(theirs))), held);
    app.elsewhere(theirs);
    app.edit(mine);
    await app.saved();
    assert.equal(show(app.fake.project(P).notepad_blocks), held);
    assert.equal(show(app.page()), held, 'the screen shows what was saved');
    assert.equal(await app.visitorSees(), visible);
    app.Store.undo();
    await app.saved();
    assert.deepEqual(app.page(), plain(theirs), 'undo changed something else, such as the section above');
    assert.equal(await app.visitorSees(), '[S anyone] s');
    app.Store.redo();
    await app.saved();
    assert.equal(show(app.page()), held);
    assert.equal(await app.visitorSees(), visible);
    assert.equal(app.Store.hasUnsaved(), false);
  });
}

test('undoing "made private" does not show visitors a line added since', async () => {
  const app = await open([S, s, heading('A', 'anyone'), p]);
  app.edit(BASE);
  await app.saved();
  app.elsewhere([...BASE, UNSEEN]);
  app.refresh();
  app.Store.undo();
  await app.saved();
  assert.equal(await app.visitorSees(), '[S anyone] s');
  assert.ok(app.page().some((b) => b.id === 'NEW'));
});

test('a private line reworded elsewhere is not shown to visitors in its new wording', async () => {
  for (const [what, mine] of CHANGES.filter(([, page]) => page.some((b) => b.id === 'p')).slice(0, 3)) {
    const app = await open(BASE);
    app.elsewhere([S, s, A, line('p', 'reworded')]);
    app.edit(mine);
    await app.saved();
    assert.equal(await app.visitorSees(), '[S anyone] s', what);
    assert.equal(show(app.page()), '[S anyone] s [A private] reworded', what);
  }
});

test('sharing again works after a share was held back', async () => {
  const app = await open(BASE);
  const share = async () => {
    // Shares section A as the page now stands.
    app.edit(app.page().map((b) => (b.id === 'A' ? { ...b, share: 'anyone', access: 'edit' } : b)));
    await app.saved();
  };
  app.elsewhere([...BASE, UNSEEN]);
  await share();
  assert.equal(await app.visitorSees(), '[S anyone] s');
  await share();
  assert.equal(await app.visitorSees(), '[S anyone] s [A anyone] p NEW');
  assert.equal(app.Store.hasUnsaved(), false);
});

test('undoing a quick series of edits brings back the exact page', async () => {
  for (const series of [
    [[s, S, A, p], [s, S, p]], // swaps two lines, then deletes the one below them
    [[line('n1'), ...BASE], [line('n1'), S, line('n2'), s, p], [p, line('n1'), S, s], [p, S, line('s', 's!'), line('n3')]],
  ]) {
    const app = await open([]);
    app.edit(BASE); // its own step, so the series starts from a page made in this tab
    for (const page of series) app.edit(page, { coalesce: true });
    const end = app.page();
    app.Store.undo();
    assert.deepEqual(app.page(), plain(BASE), 'it is not the page from before the series');
    app.Store.redo();
    assert.deepEqual(app.page(), end);
  }
});

/* ---------- random edits ---------- */

const random = (seed) => {
  // Makes a repeatable random generator; call it with n for a whole number from 0 up to n - 1.
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
};

const START = [heading('A', 'private'), line('a1'), line('a2'), heading('B', 'anyone'), line('b1'), heading('C', 'private'), line('c1')];

const shuffleEdits = (rnd, blocks, who, count, kinds) => {
  // Makes "count" random edits to a page. New lines and texts carry "who", so they are easy to trace.
  const out = blocks.map((b) => ({ ...b }));
  for (let i = 0; i < count; i++) {
    const at = rnd(out.length + 1);
    const b = out[at];
    const kind = kinds[rnd(kinds.length)];
    const fresh = `${who}${i}-${rnd(1e6)}`;
    const share = ['private', 'anyone'][rnd(2)];
    if (kind === 'add') out.splice(at, 0, line(fresh));
    else if (kind === 'head') out.splice(at, 0, heading(fresh, share));
    else if (!b) continue;
    else if (kind === 'del') out.splice(at, 1);
    else if (kind === 'edit') out[at] = { ...b, html: `${b.html}${who}` };
    else if (kind === 'type') out[at] = b.type === 'h' ? line(b.id, b.html) : { ...heading(b.id, share), html: b.html };
    else if (kind === 'share' && b.type === 'h') out[at] = { ...heading(b.id, b.share === 'private' ? 'anyone' : 'private'), html: b.html };
    else if (kind === 'move') {
      out.splice(at, 1);
      out.splice(rnd(out.length + 1), 0, b);
    }
  }
  return out;
};

const hiddenLines = (blocks) => {
  // Maps the id of every line that is not a heading to whether visitors can't see it.
  let head = null;
  const out = new Map();
  for (const b of blocks) {
    if (b.type === 'h') head = b;
    else out.set(b.id, !head || head.share === 'private');
  }
  return out;
};

test('5000 random pairs of edits: nothing new is lost, and nothing private is shown unseen', () => {
  const { Store } = loadDataLayer();
  const rnd = random(20261224);
  const mineKinds = ['add', 'head', 'del', 'edit', 'type', 'share', 'move'];
  for (let round = 0; round < 5000; round++) {
    const base = shuffleEdits(rnd, START, 'x', rnd(4), ['add', 'head', 'del', 'share']);
    const mine = shuffleEdits(rnd, base, 'm', 1 + rnd(4), mineKinds);
    const theirs = shuffleEdits(rnd, base, 't', 1 + rnd(3), ['add', 'edit']);
    const merged = plain(Store.mergeBlocks(base, mine, theirs));
    const story = `round ${round}\nbase   ${show(base)}\nmine   ${show(mine)}\ntheirs ${show(theirs)}\nmerged ${show(merged)}`;
    assert.deepEqual(plain(Store.mergeBlocks(base, mine, base)), mine, `my edits alone are not exact, ${story}`);
    assert.deepEqual(plain(Store.mergeBlocks(base, base, theirs)), theirs, `no edits of mine still changed something, ${story}`);
    const before = new Map(base.map((b) => [b.id, b]));
    const inMine = new Map(mine.map((b) => [b.id, b]));
    const hidden = hiddenLines(merged);
    const mergedIds = new Set(merged.map((b) => b.id));
    const wasHidden = hiddenLines(theirs);
    for (const b of theirs) {
      if (b.type === 'h') continue;
      const old = before.get(b.id);
      if (!old) assert.ok(mergedIds.has(b.id), `their new line ${b.id} is gone, ${story}`);
      const unseen = !old || (old.html !== b.html && inMine.get(b.id)?.html === old.html);
      if (unseen && wasHidden.get(b.id) && hidden.has(b.id)) assert.ok(hidden.get(b.id), `visitors now see ${b.id}, ${story}`);
    }
  }
});

test('300 random series of edits: undoing all and redoing all is exact', async () => {
  const rnd = random(7);
  const { Store } = loadDataLayer();
  for (let round = 0; round < 300; round++) {
    Store.reset({ projects: [{ id: P, name: 'Site', notepadBlocks: plain(START), notepadRev: 1, createdAt: 1 }], items: [] }, { writable: true });
    const page = () => {
      // Returns the lines on screen.
      return plain(Store.projects()[0].notepadBlocks);
    };
    for (let i = 0; i < 1 + rnd(5); i++) {
      Store.setNotepad(P, shuffleEdits(rnd, page(), `r${i}`, 1, ['add', 'head', 'del', 'edit', 'type', 'share', 'move']), { coalesce: rnd(2) === 1 });
    }
    const end = page();
    while (Store.undo());
    assert.deepEqual(page(), START, `undo, round ${round}`);
    while (Store.redo());
    assert.deepEqual(page(), end, `redo, round ${round}`);
  }
  Store.reset({}, { writable: false }); // stops the saves of the last round
});
