// Local SQL regression check using embedded PostgreSQL. It never connects to a
// hosted project. Auth is emulated; Realtime, GoTrue and PostgREST are not tested.
// Install @electric-sql/pglite as a dev dependency, or point PGLITE_MODULE at its
// dist/index.js. The small assertion shim executes this project's SQL assertions;
// it is not the pgTAP extension and does not replace `supabase test db`.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const moduleName = process.env.PGLITE_MODULE
  ? pathToFileURL(path.resolve(process.env.PGLITE_MODULE)).href
  : '@electric-sql/pglite';
const { PGlite } = await import(moduleName);
const db = new PGlite();
try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema extensions;
    create table auth.users (
      id uuid primary key,
      email text, aud text, role text,
      raw_app_meta_data jsonb not null default '{}',
      raw_user_meta_data jsonb not null default '{}'
    );
    create function auth.uid() returns uuid language sql stable as $$
      select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
    $$;
    grant usage on schema auth to authenticated, anon, service_role;
    alter default privileges in schema public grant all on tables to authenticated, service_role;
    alter default privileges in schema public grant all on sequences to authenticated, service_role;
    create publication supabase_realtime;
  `);
  for (const file of (await readdir(path.join(root, 'supabase/migrations'))).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(path.join(root, 'supabase/migrations', file), 'utf8'));
    console.log(`Applied ${file}`);
  }
  await db.exec(`
    create function public._verify_report(pass boolean, description text, detail text default '')
    returns text language sql as $$
      select case when pass then '__PASS__' else '__FAIL__' end || description ||
        case when detail = '' then '' else ': ' || detail end
    $$;
    create function public.plan(n integer) returns text language sql as $$ select '__PLAN__' || n $$;
    create function public.finish() returns setof text language sql as $$ select '__FINISH__'::text $$;
    create function public.ok(value boolean, description text) returns text language sql as $$
      select public._verify_report(coalesce(value, false), description)
    $$;
    create function public.is(actual anyelement, expected anyelement, description text)
    returns text language sql as $$
      select public._verify_report(actual is not distinct from expected, description,
        case when actual is not distinct from expected then '' else
          'expected=' || coalesce(expected::text, 'NULL') || ', actual=' || coalesce(actual::text, 'NULL') end)
    $$;
    create function public.lives_ok(statement text, description text) returns text language plpgsql as $$
    begin
      execute statement;
      return public._verify_report(true, description);
    exception when others then
      return public._verify_report(false, description, sqlstate || ' ' || sqlerrm);
    end $$;
    create function public.throws_ok(statement text, expected_state text, expected_message text, description text)
    returns text language plpgsql as $$
    begin
      execute statement;
      return public._verify_report(false, description, 'statement succeeded');
    exception when others then
      return public._verify_report(sqlstate = expected_state and
        (expected_message is null or sqlerrm = expected_message), description,
        case when sqlstate = expected_state and (expected_message is null or sqlerrm = expected_message)
          then '' else sqlstate || ' ' || sqlerrm end);
    end $$;
  `);
  let total = 0;
  let failures = 0;
  for (const file of (await readdir(path.join(root, 'supabase/tests/database'))).filter((f) => f.endsWith('.sql')).sort()) {
    const source = (await readFile(path.join(root, 'supabase/tests/database', file), 'utf8'))
      .replace(/^\s*create extension if not exists pgtap with schema extensions;\s*$/gm, '');
    const results = await db.exec(source);
    let planned;
    let count = 0;
    for (const result of results) {
      for (const row of result.rows ?? []) {
        for (const value of Object.values(row)) {
          if (typeof value !== 'string') continue;
          if (value.startsWith('__PLAN__')) planned = Number(value.slice(8));
          if (value.startsWith('__PASS__') || value.startsWith('__FAIL__')) {
            count++;
            total++;
            const passed = value.startsWith('__PASS__');
            if (!passed) failures++;
            console.log(`${passed ? 'PASS' : 'FAIL'} ${value.slice(8)}`);
          }
        }
      }
    }
    if (planned !== undefined && count !== planned) {
      failures++;
      console.error(`FAIL ${file}: planned ${planned} assertions, executed ${count}`);
    }
    console.log(`${file}: ${count} assertions`);
  }
  console.log(`Embedded PostgreSQL: ${total} assertions, ${failures} failures. Auth emulated; no service integration or multi-session race coverage.`);
  if (failures) process.exitCode = 1;
} finally {
  await db.close();
}
