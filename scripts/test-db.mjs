// Runs the migration + seed + workflow definitions in an in-memory Postgres
// (PGlite) and checks the rules the schema must enforce.
// Supabase's own "auth" schema is replaced by a tiny stand-in below.
// Run: npm run test:db
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite/vector';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const db = new PGlite({ extensions: { vector } });

let failed = 0;
const ok = (name) => console.log(`  ok   ${name}`);
const bad = (name, why) => { failed++; console.log(`  FAIL ${name}: ${why}`); };
async function expectOk(name, fn) { try { await fn(); ok(name); } catch (e) { bad(name, e.message); } }
async function expectError(name, sql, params, pattern) {
  try { await db.query(sql, params); bad(name, 'no error was raised'); }
  catch (e) { pattern.test(e.message) ? ok(name) : bad(name, `wrong error: ${e.message}`); }
}
const q = async (sql, params) => (await db.query(sql, params)).rows;

// --- stand-in for Supabase auth + roles
await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role authenticated;
`);

for (const f of readdirSync(join(root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
  await db.exec(read(`supabase/migrations/${f}`));
}
await db.exec(read('supabase/seed.sql'));
const wfSql = execFileSync('node', [join(root, 'scripts/workflows-to-sql.mjs')], { encoding: 'utf8' });
await db.exec(wfSql);
await db.exec(execFileSync('node', [join(root, 'scripts/checklists-to-sql.mjs')], { encoding: 'utf8' }));

const P = 'a0000000-0000-4000-8000-000000000001';
const ROOM214 = 'b0000000-0000-4000-8000-000000000003';
const ROOM216 = 'b0000000-0000-4000-8000-000000000004';
const D214A = 'c0000000-0000-4000-8000-000000000001';
const D214B = 'c0000000-0000-4000-8000-000000000002';
const WORKER = '10000000-0000-4000-8000-000000000001';
const SUP = '10000000-0000-4000-8000-000000000003';
await db.exec(`
  insert into auth.users (id) values ('${WORKER}'), ('${SUP}');
  insert into profiles (id, name) values ('${WORKER}', 'Worker A'), ('${SUP}', 'Supervisor');
  insert into project_members values ('${P}', '${WORKER}', 'worker'), ('${P}', '${SUP}', 'reviewer');
`);

console.log('Seed data');
await expectOk('location tree and assets load', async () => {
  const [{ n }] = await q('select count(*)::int n from locations');
  const [{ m }] = await q('select count(*)::int m from assets');
  if (n !== 4 || m !== 3) throw new Error(`expected 4 locations / 3 assets, got ${n} / ${m}`);
});
await expectOk('workflow definitions loaded (deficiency v3, safety observation v1)', async () => {
  const rows = await q(`select workflow_type t, max(version) v from workflow_definitions group by 1 order by 1`);
  if (JSON.stringify(rows) !== JSON.stringify([{ t: 'deficiency', v: 3 }, { t: 'safety_observation', v: 1 }])) throw new Error(JSON.stringify(rows));
});
await expectOk('checklist templates loaded', async () => {
  const rows = await q(`select checklist, jsonb_array_length(definition->'steps') n from checklist_templates order by 1`);
  const want = [{ checklist: 'daily_safety_walk', n: 7 }, { checklist: 'door_commissioning', n: 6 }, { checklist: 'fire_door_inspection', n: 8 }];
  if (JSON.stringify(rows) !== JSON.stringify(want)) throw new Error(JSON.stringify(rows));
});
await expectOk('one open checklist run per door', async () => {
  const [run] = await q(`insert into checklist_runs (project_id, template_id, asset_id, location_id, started_by)
    select $1, id, $2, $3, $4 from checklist_templates where checklist = 'door_commissioning' returning id`, [P, D214A, ROOM214, WORKER]);
  await q(`insert into checklist_answers (run_id, step_id, result, answered_by, actor_type) values ($1, 'latch', 'pass', $2, 'user')`, [run.id, WORKER]);
  try {
    await q(`insert into checklist_runs (project_id, template_id, asset_id, location_id, started_by) select $1, id, $2, $3, $4 from checklist_templates where checklist = 'door_commissioning'`, [P, D214A, ROOM214, WORKER]);
    throw new Error('a second open run was allowed');
  } catch (e) { if (!/duplicate key/.test(e.message)) throw e; }
});
await expectError('checklist answers are append-only', `update checklist_answers set result = 'fail'`, [], /append-only/);
await expectOk('only the current document revision is searchable', async () => {
  const rows = await q(`select c.revision from document_chunks c join documents d on d.id=c.document_id
    where d.status='current' and c.asset_id=$1 and c.tsv @@ plainto_tsquery('english','closer')`, [D214A]);
  if (rows.length !== 1 || rows[0].revision !== 'Rev C') throw new Error(`got ${JSON.stringify(rows)}`);
});
await expectError('second current revision of the same document is refused',
  `insert into documents (project_id,title,revision,status) values ($1,'Door Hardware Schedule','Rev D','current')`, [P], /duplicate key/);

console.log('Records and History');
let rec;
await db.query(`select set_config('app.current_user_id', $1, false)`, [WORKER]);
await expectOk('creating a record writes History automatically, attributed to the worker', async () => {
  [rec] = await q(`insert into records (project_id,type,location_id,asset_id,origin,location_source,created_by,description)
    values ($1,'deficiency',$2,$3,'crew_identified','voice_confirmed',$4,'Closer is missing') returning id`, [P, ROOM214, D214A, WORKER]);
  const h = await q('select event, by_user, actor_type from history where record_id=$1', [rec.id]);
  if (h.length !== 1 || h[0].event !== 'record_created' || h[0].by_user !== WORKER || h[0].actor_type !== 'user') throw new Error(JSON.stringify(h));
});
await db.query(`select set_config('app.current_user_id', $1, false)`, [SUP]);
await expectOk('status change is logged with from/to and the reviewer', async () => {
  await db.query(`update records set work_status='open' where id=$1`, [rec.id]);
  const [h] = await q(`select by_user, details from history where record_id=$1 and event='status_changed'`, [rec.id]);
  if (h.by_user !== SUP || h.details.from !== 'draft' || h.details.to !== 'open') throw new Error(JSON.stringify(h));
});
await expectOk('relinking to another door keeps the old door in History', async () => {
  await db.query(`update records set asset_id=$2 where id=$1`, [rec.id, D214B]);
  const [h] = await q(`select details from history where record_id=$1 and event='asset_relinked'`, [rec.id]);
  if (h.details.from !== D214A || h.details.to !== D214B) throw new Error(JSON.stringify(h));
});
await expectOk('edits keep before and after values', async () => {
  await db.query(`update records set description='Closer missing, arm bent' where id=$1`, [rec.id]);
  const [h] = await q(`select details from history where record_id=$1 and event='fields_edited'`, [rec.id]);
  if (h.details.before.description !== 'Closer is missing' || h.details.after.description !== 'Closer missing, arm bent') throw new Error(JSON.stringify(h));
});
await expectError('History cannot be changed', `update history set event='x' where record_id=$1`, [rec.id], /append-only/);
await expectError('History cannot be deleted', `delete from history where record_id=$1`, [rec.id], /append-only/);
await expectError('a record cannot be deleted', `delete from records where id=$1`, [rec.id], /append-only/);
await expectError('a duplicate client_id (offline retry) is refused, not duplicated',
  `insert into records (client_id,project_id,type,location_id,origin,location_source)
   select client_id,project_id,type,location_id,origin,location_source from records where id=$1`, [rec.id], /duplicate key/);

console.log('Evidence');
let ev;
await expectOk('evidence can be captured before any record exists (capture first)', async () => {
  [ev] = await q(`insert into evidence (project_id,kind,file_ref,location_id,asset_id,captured_by)
    values ($1,'photo','evidence/demo/photo1.jpg',$2,null,$3) returning id`, [P, ROOM214, WORKER]);
});
await expectOk('linking evidence to a record is logged', async () => {
  await db.query(`insert into record_evidence (record_id,evidence_id,purpose,linked_by) values ($1,$2,'original',$3)`, [rec.id, ev.id, WORKER]);
  const [h] = await q(`select details from history where record_id=$1 and event='evidence_linked'`, [rec.id]);
  if (h.details.purpose !== 'original') throw new Error(JSON.stringify(h));
});
await expectOk('a transcript can be filled in once', async () => {
  await db.query(`update evidence set transcript='the closer is missing', transcript_model='whisper' where id=$1`, [ev.id]);
});
await expectError('the transcript cannot be changed again', `update evidence set transcript='other' where id=$1`, [ev.id], /immutable/);
await expectError('the original photo reference cannot be changed', `update evidence set file_ref='evidence/other.jpg' where id=$1`, [ev.id], /immutable/);
await expectError('evidence cannot be deleted', `delete from evidence where id=$1`, [ev.id], /append-only/);
await expectOk('unlinking evidence is logged and the link row stays', async () => {
  await db.query(`update record_evidence set unlinked_at=now(), unlinked_by=$3 where record_id=$1 and evidence_id=$2`, [rec.id, ev.id, SUP]);
  const rows = await q(`select 1 from history where record_id=$1 and event='evidence_unlinked'`, [rec.id]);
  if (rows.length !== 1) throw new Error('no unlink event');
});

console.log('Row-level security');
await db.exec('grant usage on schema public, auth to authenticated; grant select on all tables in schema public to authenticated; grant execute on all functions in schema public to authenticated;');
const asUser = async (uid, sql, params) => {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${uid}',false);`);
  try { return await q(sql, params); } finally { await db.exec('reset role'); }
};
await expectOk('a project member can read the project', async () => {
  const rows = await asUser(WORKER, 'select id from projects');
  if (rows.length !== 1) throw new Error(`saw ${rows.length} projects`);
});
await expectOk('a stranger sees nothing', async () => {
  const stranger = '10000000-0000-4000-8000-0000000000ff';
  const rows = await asUser(stranger, 'select (select count(*) from projects)::int p, (select count(*) from records)::int r, (select count(*) from history)::int h');
  if (rows[0].p || rows[0].r || rows[0].h) throw new Error(JSON.stringify(rows[0]));
});
await expectOk('signed-in users cannot write directly', async () => {
  await db.exec('set role authenticated');
  try {
    await db.exec(`insert into projects (name) values ('x')`);
    throw new Error('the insert was allowed');
  } catch (e) {
    if (!/row-level security|permission denied/.test(e.message)) throw e;
  } finally {
    await db.exec('reset role');
  }
});

console.log(failed ? `\n${failed} check(s) failed` : '\nAll database checks passed');
process.exit(failed ? 1 : 0);
