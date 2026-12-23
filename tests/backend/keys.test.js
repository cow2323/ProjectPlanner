// The "Supabase keys" rules in the root AGENTS.md. Failures name the file and line, never the key.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { read, ROOT } from '../helpers/project.js';

const CONFIG = 'backend/js/config.js';
const FORBIDDEN = [
  ['secret key', /sb_secret_[\w-]{6,}/],
  ['legacy JWT key', /eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
];
const PUBLISHABLE = /sb_publishable_[\w-]{6,}/;

const keysIn = (text, rules) => {
  // Lists the kinds of key found in some text with their line numbers, without the keys themselves.
  return text.split('\n').flatMap((line, i) =>
    rules.filter(([, pattern]) => pattern.test(line)).map(([kind]) => `${kind} on line ${i + 1}`));
};

const projectFiles = (dir = ROOT) => {
  // Lists every file in the project, including hidden ones, except installed packages and git data.
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return ['.git', 'node_modules'].includes(e.name) ? [] : projectFiles(full);
    return e.isFile() ? [path.relative(ROOT, full)] : [];
  });
};

const findKeys = (rules, skip = []) => {
  // Searches the whole project for keys and returns "file: kind on line n" for each.
  return projectFiles().filter((f) => !skip.includes(f)).flatMap((f) => keysIn(read(f), rules).map((k) => `${f}: ${k}`));
};

test('config.js holds a publishable key and a Supabase address', () => {
  const window = {};
  vm.runInNewContext(read(CONFIG), { window });
  const { supabaseUrl, supabaseAnonKey } = window.PP_CONFIG;
  // assert.ok, not assert.match: match would print the key when it fails.
  assert.ok(new RegExp(`^${PUBLISHABLE.source}$`).test(supabaseAnonKey), 'the key must start with sb_publishable_');
  assert.ok(/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(supabaseUrl), 'the address must be https://<project>.supabase.co');
});

test('no file contains a secret key or a legacy key', () => {
  assert.deepEqual(findKeys(FORBIDDEN), []);
});

test('the publishable key is only in config.js', () => {
  assert.deepEqual(findKeys([['publishable key', PUBLISHABLE]], [CONFIG]), []);
});

test('the key search recognises each kind of key', () => {
  // Built from parts so this file does not trip the search itself.
  const part = 'a1B2'.repeat(6);
  const jwt = ['eyJ', '.eyJ', '.'].map((p) => p + part).join('');
  assert.deepEqual(keysIn(`ok\nkey = "${'sb_secret_' + part}"\n${jwt}`, FORBIDDEN), ['secret key on line 2', 'legacy JWT key on line 3']);
  assert.deepEqual(keysIn('Never use sb_secret_... or eyJ keys', FORBIDDEN), []);
});
