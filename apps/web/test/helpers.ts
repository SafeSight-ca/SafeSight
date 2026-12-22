import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Db, Queryable } from '../lib/db';
import type { Ctx } from '../lib/context';
import { localAccounts } from '../lib/accounts';
import type { FileStorage } from '../lib/storage';
import { createPostgresDb } from '../lib/db-postgres';
import postgres from 'postgres';
import { setEmbedderForTests } from '../lib/documents/embeddings';

// Tests never call the real embedding model: word search only, unless a test sets a fake one.
setEmbedderForTests(null);

const root = join(import.meta.dirname, '..', '..', '..');

export const IDS = {
  project: 'a0000000-0000-4000-8000-000000000001',
  room214: 'b0000000-0000-4000-8000-000000000003',
  room216: 'b0000000-0000-4000-8000-000000000004',
  level2: 'b0000000-0000-4000-8000-000000000002',
  d214a: 'c0000000-0000-4000-8000-000000000001',
  d214b: 'c0000000-0000-4000-8000-000000000002',
  d216a: 'c0000000-0000-4000-8000-000000000003',
  workerA: '10000000-0000-4000-8000-000000000001',
  workerB: '10000000-0000-4000-8000-000000000002',
  supervisor: '10000000-0000-4000-8000-000000000003',
  contractor: '10000000-0000-4000-8000-000000000004',
  stranger: '10000000-0000-4000-8000-0000000000ff',
};

const USERS: [string, string, string][] = [
  [IDS.workerA, 'Worker A', 'worker'], [IDS.workerB, 'Worker B', 'worker'],
  [IDS.supervisor, 'Supervisor', 'reviewer'], [IDS.contractor, 'Door contractor', 'assignee'],
];

let dbCount = 0;

/**
 * A fresh database per test, with every migration, the seed data, the workflows
 * and four demo users. In-memory PGlite by default. Set TEST_PG_URL to a real
 * Postgres server that has a prepared "safesight_template" database to run the
 * same tests through the production driver (see apps/web/README.md).
 */
export async function createTestDb(): Promise<Db> {
  if (process.env.TEST_PG_URL) {
    const admin = postgres(process.env.TEST_PG_URL, { max: 1, onnotice: () => {} });
    const name = `t_${process.pid}_${++dbCount}`;
    await admin.unsafe(`create database ${name} template safesight_template`);
    await admin.end();
    const url = new URL(process.env.TEST_PG_URL);
    url.pathname = `/${name}`;
    return createPostgresDb(url.toString());
  }
  const pg = new PGlite({ extensions: { vector } });
  await pg.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role authenticated;`);
  const dir = join(root, 'supabase', 'migrations');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(join(dir, f), 'utf8'));
  await pg.exec(readFileSync(join(root, 'supabase', 'seed.sql'), 'utf8'));
  await pg.exec(execFileSync('node', [join(root, 'scripts', 'workflows-to-sql.mjs')], { encoding: 'utf8' }));
  await pg.exec(execFileSync('node', [join(root, 'scripts', 'checklists-to-sql.mjs')], { encoding: 'utf8' }));
  for (const [id, name, role] of USERS) {
    await pg.query('insert into auth.users (id) values ($1)', [id]);
    await pg.query('insert into profiles (id, name) values ($1, $2)', [id, name]);
    await pg.query('insert into project_members values ($1, $2, $3)', [IDS.project, id, role]);
  }
  await pg.query('insert into auth.users (id) values ($1)', [IDS.stranger]);
  await pg.query(`insert into profiles (id, name) values ($1, 'Stranger')`, [IDS.stranger]);

  const wrap = (x: { query: PGlite['query'] }): Queryable => ({
    query: async (sql, params = []) => (await x.query(sql, params as unknown[])).rows as never,
  });
  return { ...wrap(pg), transaction: (fn) => pg.transaction((tx) => fn(wrap(tx))) };
}

/** SQL that adds the demo users to a prepared template database. */
export const templateUsersSql = () =>
  USERS.map(([id, name, role]) => `insert into auth.users (id) values ('${id}');
insert into profiles (id, name) values ('${id}', '${name}');
insert into project_members values ('${IDS.project}', '${id}', '${role}');`).join('\n')
  + `\ninsert into auth.users (id) values ('${IDS.stranger}');\ninsert into profiles (id, name) values ('${IDS.stranger}', 'Stranger');`;

export const fakeStorage: FileStorage = {
  createUploadUrl: async (path) => ({ url: `https://storage.test/upload/${path}`, token: 't' }),
  createDownloadUrl: async (path) => `https://storage.test/download/${path}`,
  download: async (path) => ({ data: new TextEncoder().encode(`audio:${path}`).buffer as ArrayBuffer, contentType: 'audio/wav' }),
};

export const as = (db: Db, userId: string, actorType: 'user' | 'ai' = 'user'): Ctx => ({ db, userId, actorType, storage: fakeStorage, accounts: localAccounts() });

let n = 0;
/** Deterministic client ids for tests. */
export const cid = () => `f0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
