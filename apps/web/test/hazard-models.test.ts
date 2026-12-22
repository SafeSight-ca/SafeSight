/** Setup > AI models: turning hazard models on and off per project. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, fakeStorage, IDS } from './helpers';
import { createEvidence } from '../lib/services/evidence';
import { hazardQueue, saveWorkerResult } from '../lib/services/hazards';
import { appChecksOn, modelEnabled, modelStatuses, setModelEnabled } from '../lib/services/hazard-models';
import { setHazardModelsForTests } from '../lib/hazards/models';
import type { Db } from '../lib/db';

const P = IDS.project, QWEN = 'spark-qwen3.8-27b', GEMMA = 'spark-gemma-4-e4b';
const qwen = { level: 'deep' as const, model: 'qwen/qwen3.8-27b', version: 'v1' };
const gemma = { ...qwen, model: 'google/gemma-4-e4b' };
const photo = async (db: Db) => (await createEvidence(as(db, IDS.workerA), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
async function setup() {
  const db = await createTestDb();
  await db.query(`update project_members set role = 'admin' where user_id = $1`, [IDS.workerB]);
  return { db, admin: as(db, IDS.workerB) };
}

test('only an admin can switch a model, and only a known one', async () => {
  const { db, admin } = await setup();
  for (const who of [IDS.workerA, IDS.supervisor]) await assert.rejects(setModelEnabled(as(db, who), { projectId: P, key: QWEN, enabled: false }), /only an admin/);
  await assert.rejects(setModelEnabled(as(db, IDS.stranger), { projectId: P, key: QWEN, enabled: false }), /not a member/);
  await assert.rejects(setModelEnabled({ ...admin, actorType: 'ai' }, { projectId: P, key: QWEN, enabled: false }), /only a person/);
  await assert.rejects(setModelEnabled(admin, { projectId: P, key: 'nope', enabled: true }), /unknown AI model/);
  assert.equal(await modelEnabled(db, P, QWEN), true, 'on until switched off');
  await setModelEnabled(admin, { projectId: P, key: QWEN, enabled: false });
  assert.equal(await modelEnabled(db, P, QWEN), false);
  await setModelEnabled(admin, { projectId: P, key: QWEN, enabled: true });
  assert.equal(await modelEnabled(db, P, QWEN), true);
});

test('the worker gets photos only for models that are on in that project', async () => {
  const { db, admin } = await setup();
  await photo(db);
  const n = async (q: typeof qwen) => (await hazardQueue(db, fakeStorage, q)).photos.length;
  assert.deepEqual([await n(qwen), await n(gemma)], [1, 0], 'defaults: qwen on, gemma off');
  await setModelEnabled(admin, { projectId: P, key: QWEN, enabled: false });
  await setModelEnabled(admin, { projectId: P, key: GEMMA, enabled: true });
  assert.deepEqual([await n(qwen), await n(gemma)], [0, 1]);
  const other = cid();
  await db.query(`insert into projects (id, name) values ($1, 'Other')`, [other]);
  await db.query(`insert into evidence (client_id, project_id, kind, file_ref, captured_by, captured_at) values ($1, $2, 'photo', 'o/x.jpg', $3, now())`, [cid(), other, IDS.workerA]);
  assert.equal(await n(qwen), 1, 'another project keeps its own switch');
});

test('Claude off in a project stops the automatic check there', async () => {
  const { db, admin } = await setup();
  let calls = 0;
  setHazardModelsForTests({ fast: { name: 'claude-baseline', version: '1', async check() { calls++; return []; } } });
  try {
    assert.equal(await appChecksOn(db, P), true);
    await setModelEnabled(admin, { projectId: P, key: 'claude', enabled: false });
    assert.equal(await appChecksOn(db, P), false);
    await photo(db);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(calls, 0);
    await setModelEnabled(admin, { projectId: P, key: 'claude', enabled: true });
    await photo(db);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(calls, 1);
  } finally { setHazardModelsForTests(undefined); }
});

test('the panel shows switches, connection, counts and the last error', async () => {
  const { db, admin } = await setup();
  const a = await photo(db), b = await photo(db);
  const get = async (key: string) => (await modelStatuses(admin, { projectId: P })).models.find((m) => m.key === key)!;
  assert.equal((await get(QWEN)).ready, false, 'the Spark never called');
  await hazardQueue(db, fakeStorage, qwen);
  assert.equal((await get(QWEN)).ready, true);
  await saveWorkerResult(db, { evidenceId: a, ...qwen, findings: [], durationMs: 60000 });
  await saveWorkerResult(db, { evidenceId: b, ...qwen, error: 'model timed out' });
  await setModelEnabled(admin, { projectId: P, key: QWEN, enabled: false });
  const m = await get(QWEN);
  assert.deepEqual([m.enabled, m.photos, m.failed, m.avgSeconds, m.lastError, m.changedBy], [false, 1, 1, 60, 'model timed out', 'Worker B']);
  assert.equal((await get('claude')).photos, 0, 'Spark checks are not counted as Claude');
  await db.query(`update hazard_workers set last_seen_at = now() - interval '1 hour'`);
  assert.equal((await get(QWEN)).ready, false);
  assert.equal((await modelStatuses(as(db, IDS.supervisor), { projectId: P })).canEdit, false);
  await assert.rejects(modelStatuses(as(db, IDS.workerA), { projectId: P }), /supervisors/);
});

test('without migration 0011 every model keeps its default', async () => {
  const { db, admin } = await setup();
  await photo(db);
  await db.query('drop table hazard_model_settings');
  await db.query('drop table hazard_workers');
  assert.equal((await hazardQueue(db, fakeStorage, qwen)).photos.length, 1);
  assert.equal((await hazardQueue(db, fakeStorage, gemma)).photos.length, 0);
  assert.equal(await modelEnabled(db, P, 'claude'), true);
  assert.equal((await modelStatuses(admin, { projectId: P })).models.length, 3);
});
