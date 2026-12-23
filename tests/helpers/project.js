// Where the app under test lives. PP_ROOT lets the suite run against another copy of the project.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

export const TESTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = path.resolve(process.env.PP_ROOT || path.join(TESTS, '..'));
export const read = (rel) => {
  // Reads a file of the project under test.
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
};

export const plain = (v) => {
  // Compare plain data only (objects made inside a vm have different prototypes).
  return JSON.parse(JSON.stringify(v));
};

export const known = (reason) => {
  // Marks a test for a bug that is known and not fixed yet. It asserts the CORRECT behaviour, so it
  // fails today; `todo` keeps that from failing the run. Once it passes, delete the marker.
  return { todo: `known problem: ${reason}` };
};
