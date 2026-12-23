// A throwaway Postgres with just enough of Supabase (auth.users, auth.uid(), roles) to run
// backend/supabase/*.sql for real. Uses a temporary folder and a private socket, no network port.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const env = { ...process.env, LC_ALL: 'C', PGOPTIONS: '-c client_min_messages=warning' };
const run = (cmd, args, opts = {}) => {
  // Runs a program and waits for it to finish.
  return spawnSync(cmd, args, { env, encoding: 'utf8', ...opts });
};
export const hasPostgres = ['initdb', 'pg_ctl', 'psql'].every((c) => run(c, ['--version']).status === 0);

const STUB = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
`;

export const startPostgres = () => {
  // Starts a temporary database with the Supabase basics in place. Call stop() to delete it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-pg-'));
  const data = path.join(dir, 'data');
  const must = (r, what) => {
    // Throws if a program failed, saying what it was doing.
    if (r.status !== 0) throw new Error(`${what}: ${r.stderr || r.stdout || r.error}`);
  };
  const stop = () => {
    // Stops the database and deletes its folder.
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    must(run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync', '--encoding=UTF8']), 'initdb');
    must(run('pg_ctl', ['-D', data, '-w', '-l', path.join(dir, 'log'), '-o', `-k ${dir} -c listen_addresses='' -c fsync=off`, 'start'], { stdio: ['ignore', 'ignore', 'pipe'] }), 'pg_ctl start');
  } catch (e) { stop(); throw e; }

  const psql = (sql) => {
    // Runs SQL as the database owner and returns the output as text.
    const r = run('psql', ['-h', dir, '-U', 'postgres', '-d', 'postgres', '-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: sql });
    if (r.status !== 0) throw new Error(r.stderr.trim());
    return r.stdout.trim();
  };
  psql(STUB);
  return {
    stop, psql,
    as(user, sql) {
      // Run SQL as the API would: role 'anon', or 'authenticated' with a user id.
      return psql(`begin; set local role ${user ? 'authenticated' : 'anon'}; set local "request.jwt.claim.sub" = '${user || ''}'; ${sql}; commit;`);
    },
  };
};
export const lit = (v) => {
  // Quotes a value (or JSON) for use in SQL.
  return `'${(typeof v === 'string' ? v : JSON.stringify(v)).replace(/'/g, "''")}'`;
};
