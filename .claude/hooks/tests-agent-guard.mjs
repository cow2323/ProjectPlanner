// PreToolUse hook for the "tests" agent: it may read and run frontend/ and backend/, and write only
// in tests/. Exit code 2 blocks the call and shows the message to the agent.
import fs from 'node:fs';
import path from 'node:path';

const root = fs.realpathSync(path.resolve(import.meta.dirname, '../..'));
const tests = path.join(root, 'tests');
const block = (why) => { console.error(`Blocked for the tests agent: ${why}`); process.exit(2); };

let call;
try { call = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { block('could not read the tool call.'); }
const { tool_name: tool, tool_input: input = {}, cwd = root } = call;

/** Resolve symlinks in the part of the path that exists, so a link can't lead out of tests/. */
function real(p) {
  const rest = [];
  let cur = p;
  while (!fs.existsSync(cur)) { rest.unshift(path.basename(cur)); cur = path.dirname(cur); }
  return path.join(fs.realpathSync(cur), ...rest);
}

if (tool === 'Bash') {
  const cmd = String(input.command || '').trim();
  if (/[;&|<>`$\n\\(){}]/.test(cmd)) block('run one plain command at a time (no pipes, redirects, variables or chaining).');
  const run = /^(?:\.\/)?tests\/run\.sh(?: [\w./-]+)?$/.test(cmd) || new RegExp(`^${tests.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/run\\.sh(?: [\\w./-]+)?$`).test(cmd);
  if (!run && !/^(ls|cat|head|tail|grep|wc|diff)( |$)/.test(cmd)) block('only tests/run.sh and ls, cat, head, tail, grep, wc, diff are allowed.');
} else {
  const target = input.file_path || input.notebook_path;
  if (!target) block('no file path given.');
  const file = real(path.resolve(cwd, target));
  if (!file.startsWith(tests + path.sep)) block('it can only write inside tests/. Report the change that is needed instead.');
  if (file === path.join(tests, 'run.sh')) block('tests/run.sh enforces the read-only rule, so only the coordinator edits it.');
}
