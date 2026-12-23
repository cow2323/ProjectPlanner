// Problems listed in frontend/AGENTS.md. Each test asserts the correct behaviour.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { hasChrome, browserSuite } from '../helpers/browser.js';
import { known, read } from '../helpers/project.js';
import { owner, section, TOKEN } from '../helpers/samples.js';

describe('share dialog', { skip: hasChrome ? false : 'Google Chrome is not installed' }, () => {
  const use = browserSuite({ before, after });
  for (const [when, share_token] of [['before the link is created', null], ['once the link exists', TOKEN]]) {
    test(`does not promise "no changes" when a section can be edited (${when})`, known('the share dialog is misleading'), () =>
      use(owner({ share_token, notepad_blocks: section('anyone', 'edit') }), {}, async (page) => {
        await page.click('#settingsBtn');
        await page.click('#shareProjectBtn');
        const text = await page.text('#shareBody');
        assert.match(text, /Share this project/);
        assert.ok(!/can[’']t make changes/i.test(text), 'the dialog says people can’t make changes');
      }));
  }
});

test('the Supabase library is locked to one exact version', known('the Supabase library is not pinned'), () => {
  const tags = read('index.html').match(/<script\b[^>]*\bsrc=[^>]*>/g);
  const remote = tags.filter((t) => /src="(https?:)?\/\//.test(t));
  for (const tag of remote) {
    assert.match(tag, /@\d+\.\d+\.\d+/, 'no exact version');
    assert.match(tag, /integrity="sha(256|384|512)-/, 'no integrity check');
    assert.match(tag, /crossorigin/, 'integrity needs crossorigin on another site');
  }
});
