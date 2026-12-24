// Shortcuts for browser tests that edit a notepad while someone else changes it too.
import { PROJECT } from './samples.js';

export const lines = (...texts) => {
  // Builds plain notepad lines, each with an id made from its text.
  return texts.map((t) => ({ id: `l-${t}`, type: 'p', html: t }));
};

export const stored = (page) => {
  // Returns the text of every notepad line in the database.
  return page.eval((id) => fake.project(id).notepad_blocks.map((b) => b.html), PROJECT);
};

export const untilStored = (page, html) => {
  // Waits until the database has a notepad line with exactly this text.
  return page.until((id, h) => fake.project(id).notepad_blocks.some((b) => b.html === h), PROJECT, html);
};

export const onScreen = (page) => {
  // Returns the text of every notepad line on screen.
  return page.eval(() => [...document.querySelectorAll('.np-text')].map((e) => e.textContent));
};

export const untilOnScreen = (page, text) => {
  // Waits until a notepad line with exactly this text is on screen.
  return page.until((t) => [...document.querySelectorAll('.np-text')].some((e) => e.textContent === t), text);
};

export const putCaret = (page, line, pos) => {
  // Puts the cursor in an editable line, counted from 0, at a character position.
  return page.eval((i, at) => {
    const e = document.querySelectorAll('.np-text[contenteditable]')[i];
    e.focus();
    getSelection().collapse(e.firstChild || e, at);
  }, line, pos);
};

export const caret = (page) => {
  // Returns the text the cursor is in and its position there.
  return page.eval(() => [getSelection().anchorNode?.textContent, getSelection().anchorOffset]);
};

export const elsewhere = (page, change) => {
  // Lets someone else save a change to the notepad, given as a function of its lines, and has the page
  // look for changes straight away.
  return page.eval(`(id) => {
    const p = fake.project(id);
    (${change})(p.notepad_blocks);
    p.notepad_rev++;
    document.dispatchEvent(new Event('visibilitychange'));
  }`, PROJECT);
};

export const duringNext = (page, op, line) => {
  // Lets someone else add a line at the end of the notepad just as the next request of this kind arrives.
  return page.eval((id, o, l) => fake.before(o, () => {
    fake.project(id).notepad_blocks.push(l);
    fake.project(id).notepad_rev++;
  }), PROJECT, op, line);
};

export const closeWarns = (page) => {
  // Acts like closing the tab, and tells whether the page warned about unsaved changes.
  return page.eval(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
};

export const untilNoWarning = (page) => {
  // Waits until closing the tab would not warn any more.
  return page.until(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
};
