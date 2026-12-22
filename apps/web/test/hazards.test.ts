/** Hazard checks (plan step 1): the answer format, checking a photo, and who sees the result. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { as, cid, createTestDb, IDS } from './helpers';
import { createEvidence } from '../lib/services/evidence';
import { checkPhoto, hazardsForEvidence } from '../lib/services/hazards';
import { HAZARD_TYPES, normalizeFindings, type Finding } from '../lib/hazards/findings';
import { hazardModels, setHazardModelsForTests, type HazardModel } from '../lib/hazards/models';
import { listAlerts } from '../lib/services/alerts';
import type { Db } from '../lib/db';

const P = IDS.project;
const photo = async (db: Db, user = IDS.workerA) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;

function fake(name: string, answer: Finding[] | Error, version = '1'): HazardModel & { calls: number } {
  return {
    name, version, calls: 0,
    async check() { this.calls++; if (answer instanceof Error) throw answer; return answer; },
  };
}
const edge: Finding = { hazardType: 'fall', riskLevel: 'high', certainty: 'likely', reason: 'Open edge at the stair with no guardrail', box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } };

test('the hazard types match the safety observation workflow', () => {
  const wf = JSON.parse(readFileSync(new URL('../../../config/workflows/safety_observation.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(HAZARD_TYPES).sort(), [...wf.fields.hazard_type.options].sort());
});

test('a model answer is made safe to store', () => {
  const out = normalizeFindings({ findings: [
    { hazardType: 'Fall', riskLevel: 'HIGH', certainty: 'likely', reason: '  Open   edge ', box: { x: -0.2, y: 0.5, w: 0.5, h: 2 } },
    { hazardType: 'flying pigs', riskLevel: 'extreme', reason: 'Something odd' },
    { hazardType: 'ppe', riskLevel: 'low', certainty: 'sure', reason: '   ' },
    { hazardType: 'slip-trip', riskLevel: 'low', reason: 'Cords across the floor', box: { x: 0.1, y: 0.1, w: 0, h: 0.2 } },
  ] });
  assert.deepEqual(out, [
    { hazardType: 'fall', riskLevel: 'high', certainty: 'likely', reason: 'Open edge', box: { x: 0, y: 0.5, w: 0.5, h: 1 } },
    { hazardType: 'other', riskLevel: 'medium', certainty: 'possible', reason: 'Something odd' },
    { hazardType: 'slip_trip', riskLevel: 'low', certainty: 'possible', reason: 'Cords across the floor' },
  ]);
  assert.equal(normalizeFindings({ findings: Array.from({ length: 9 }, () => ({ hazardType: 'fire', riskLevel: 'low', reason: 'x' })) }).length, 5, 'at most 5');
  assert.throws(() => normalizeFindings({ hazards: [] }), /answer format/);
});

test('checks are off unless turned on', () => {
  const before = process.env.HAZARD_CHECKS;
  delete process.env.HAZARD_CHECKS;
  try { assert.deepEqual(hazardModels(), {}); } finally { if (before !== undefined) process.env.HAZARD_CHECKS = before; }
});

test('a photo is checked once per model version; a finding never becomes a record or an alert', async () => {
  const db = await createTestDb();
  const id = await photo(db);
  const count = async () => (await db.query<{ n: number }>('select count(*)::int as n from records'))[0].n;
  const recordsBefore = await count();
  const fast = fake('fast-model', [edge]);
  const models = { fast, standard: fast };
  const out = await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, models);
  assert.equal(out.check?.status, 'done');
  assert.equal(out.check?.findings, 1);
  assert.equal(out.suggestions[0].hazard_type, 'fall');
  assert.equal(out.suggestions[0].status, 'new');
  assert.deepEqual(out.suggestions[0].box, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  assert.equal(fast.calls, 1, 'the same model as fast and standard looks only once');

  const again = await checkPhoto(as(db, IDS.supervisor), { evidenceId: id }, models);
  assert.equal(fast.calls, 1, 'not checked twice');
  assert.equal(again.suggestions.length, 1);
  await checkPhoto(as(db, IDS.supervisor), { evidenceId: id }, { fast: fake('fast-model', [], '2') });
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from hazard_checks where evidence_id = $1', [id]);
  assert.equal(n, 2, 'a new model version checks again');

  assert.equal(await count(), recordsBefore, 'no record from the AI alone');
  assert.equal((await listAlerts(as(db, IDS.supervisor))).unread, 0, 'no alert from the AI alone');
});

test('a fast finding goes on to a different standard model; nothing found stays quiet', async () => {
  const db = await createTestDb();
  const a = await photo(db), b = await photo(db);
  const fast = fake('jev', [{ ...edge, certainty: 'possible', box: undefined }]);
  const standard = fake('qwen3-vl', [edge]);
  const out = await checkPhoto(as(db, IDS.workerA), { evidenceId: a }, { fast, standard });
  assert.equal(standard.calls, 1);
  assert.deepEqual(out.suggestions.map((s) => s.certainty), ['possible', 'likely']);

  const quiet = fake('jev', []);
  const out2 = await checkPhoto(as(db, IDS.workerA), { evidenceId: b }, { fast: quiet, standard });
  assert.equal(out2.suggestions.length, 0);
  assert.equal(out2.check?.findings, 0);
  assert.equal(standard.calls, 1, 'nothing found: no second look');
});

test('a failed check is saved and can be tried again', async () => {
  const db = await createTestDb();
  const id = await photo(db);
  const out = await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, { fast: fake('m', new Error('model server down')) });
  assert.equal(out.check?.status, 'failed');
  assert.match(out.check?.error ?? '', /down/);
  const retry = await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, { fast: fake('m', [edge]) });
  assert.equal(retry.check?.status, 'done');
  assert.equal(retry.suggestions.length, 1);
});

test('only photos are checked, and only supervisors see the suggestions', async () => {
  const db = await createTestDb();
  const id = await photo(db);
  const voice = (await createEvidence(as(db, IDS.workerA), { clientId: cid(), projectId: P, kind: 'voice_note', fileRef: `${P}/x/${cid()}.m4a`, contentType: 'audio/m4a' })).evidence.id as string;
  const models = { fast: fake('m', [edge]) };
  await assert.rejects(checkPhoto(as(db, IDS.workerA), { evidenceId: voice }, models), /only photos/);
  await assert.rejects(checkPhoto(as(db, IDS.stranger), { evidenceId: id }, models));
  await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, models);
  const seen = await hazardsForEvidence(as(db, IDS.supervisor), { projectId: P, evidenceIds: [id] });
  assert.equal(seen.suggestions.length, 1);
  assert.equal(seen.checks.length, 1);
  await assert.rejects(hazardsForEvidence(as(db, IDS.workerA), { projectId: P, evidenceIds: [id] }), /supervisors/);
});

test('with checks on, a new photo is checked in the background', async () => {
  const db = await createTestDb();
  const fast = fake('bg', [edge]);
  setHazardModelsForTests({ fast });
  try {
    const id = await photo(db);
    for (let i = 0; i < 50 && fast.calls === 0; i++) await new Promise((r) => setTimeout(r, 20));
    for (let i = 0; i < 50; i++) {
      const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from hazard_suggestions where evidence_id = $1', [id]);
      if (n === 1) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from hazard_suggestions where evidence_id = $1', [id]);
    assert.equal(n, 1);
  } finally { setHazardModelsForTests(undefined); }
});

// ---- Step 2: the suggestions list, the overnight worker, accuracy -------------------

import { acceptSuggestion, dismissSuggestion, hazardAccuracy, hazardQueue, hazardSummary, listSuggestions, saveWorkerResult, workerTokenOk } from '../lib/services/hazards';
import { createDraft } from '../lib/services/records';
import { fakeStorage } from './helpers';

const placedPhoto = async (db: Db, locationId = IDS.room216, user = IDS.workerA) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg', locationId })).evidence.id as string;

test('accept: a supervisor turns a suggestion into a safety observation draft, once', async () => {
  const db = await createTestDb();
  const id = await placedPhoto(db);
  const { suggestions: [s] } = await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, { fast: fake('m', [edge]) });
  await assert.rejects(acceptSuggestion(as(db, IDS.workerA), { suggestionId: s.id }), /supervisors/);
  await assert.rejects(acceptSuggestion(as(db, IDS.supervisor, 'ai'), { suggestionId: s.id }), /only a person/);
  const out = await acceptSuggestion(as(db, IDS.supervisor), { suggestionId: s.id, riskLevel: 'medium', description: 'No guardrail at the stair' });
  assert.ok(out.created);
  const [r] = await db.query<{ type: string; origin: string; fields: Record<string, string>; location_id: string; description: string; created_by: string }>('select * from records where id = $1', [out.recordId]);
  assert.equal(r.type, 'safety_observation');
  assert.equal(r.origin, 'ai_suggested_reviewer_accepted');
  assert.deepEqual(r.fields, { hazard_type: 'fall', risk_level: 'medium' });
  assert.equal(r.location_id, IDS.room216);
  assert.equal(r.description, 'No guardrail at the stair');
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from record_evidence where record_id = $1 and evidence_id = $2', [out.recordId, id]);
  assert.equal(n, 1, 'the photo is on the record');
  const again = await acceptSuggestion(as(db, IDS.supervisor), { suggestionId: s.id });
  assert.equal(again.recordId, out.recordId, 'pressing Accept twice makes one record');
  assert.equal(again.created, false);
  await assert.rejects(dismissSuggestion(as(db, IDS.supervisor), { suggestionId: s.id, reason: 'not_a_hazard' }), /already accepted/);
});

test('accept needs a place when the photo has none; dismiss keeps the reason', async () => {
  const db = await createTestDb();
  const id = await photo(db);
  const { suggestions: [a, b] } = await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, { fast: fake('m', [edge, { ...edge, hazardType: 'housekeeping', riskLevel: 'low' }]) });
  await assert.rejects(acceptSuggestion(as(db, IDS.supervisor), { suggestionId: a.id }), /choose where/);
  const ok = await acceptSuggestion(as(db, IDS.supervisor), { suggestionId: a.id, locationId: IDS.room214 });
  assert.ok(ok.recordId);
  await dismissSuggestion(as(db, IDS.supervisor), { suggestionId: b.id, reason: 'other', note: 'It is a storage area' });
  const [row] = await db.query<{ status: string; dismiss_reason: string; decided_by: string }>('select * from hazard_suggestions where id = $1', [b.id]);
  assert.deepEqual([row.status, row.dismiss_reason, row.decided_by], ['dismissed', 'other: It is a storage area', IDS.supervisor]);
  await assert.rejects(acceptSuggestion(as(db, IDS.supervisor), { suggestionId: b.id, locationId: IDS.room214 }), /dismissed/);
  const waiting = await listSuggestions(as(db, IDS.supervisor), { projectId: P });
  assert.equal(waiting.items.length, 0);
  const decided = await listSuggestions(as(db, IDS.supervisor), { projectId: P, view: 'decided' });
  assert.equal(decided.items.length, 2);
  await assert.rejects(listSuggestions(as(db, IDS.workerA), { projectId: P }), /supervisors/);
});

test('the list shows high risk first, with the photo place and a summary for Today', async () => {
  const db = await createTestDb();
  const id = await placedPhoto(db, IDS.room214);
  await checkPhoto(as(db, IDS.workerA), { evidenceId: id }, { fast: fake('m', [{ ...edge, riskLevel: 'low', hazardType: 'ppe' }, edge]) });
  const { items, counts } = await listSuggestions(as(db, IDS.supervisor), { projectId: P });
  assert.deepEqual(items.map((i) => i.risk_level), ['high', 'low']);
  assert.match(items[0].place ?? '', /Room 214/);
  assert.equal(items[0].photo_url, `https://storage.test/download/${(await db.query<{ file_ref: string }>('select file_ref from evidence where id = $1', [id]))[0].file_ref}`);
  assert.deepEqual([counts.waiting, counts.high], [2, 1]);
  const sum = await hazardSummary(as(db, IDS.supervisor), { projectId: P });
  assert.deepEqual([sum.waiting, sum.high, sum.overnight], [2, 1, 0]);
});

test('the overnight worker: a key is needed, it gets unchecked photos, its results are saved once', async () => {
  const before = process.env.HAZARD_WORKER_TOKEN;
  process.env.HAZARD_WORKER_TOKEN = 'k'.repeat(32);
  try {
    assert.equal(workerTokenOk(`Bearer ${'k'.repeat(32)}`), true);
    assert.equal(workerTokenOk(`Bearer ${'k'.repeat(31)}x`), false);
    assert.equal(workerTokenOk(null), false);
    process.env.HAZARD_WORKER_TOKEN = 'short';
    assert.equal(workerTokenOk('Bearer short'), false, 'a short key never opens the routes');
  } finally { if (before === undefined) delete process.env.HAZARD_WORKER_TOKEN; else process.env.HAZARD_WORKER_TOKEN = before; }

  const db = await createTestDb();
  const a = await placedPhoto(db), b = await placedPhoto(db);
  const q = { level: 'deep' as const, model: 'multi-agent', version: '7' };
  const first = await hazardQueue(db, fakeStorage, q);
  assert.deepEqual(first.photos.map((p) => p.evidenceId).sort(), [a, b].sort());
  assert.match(first.photos[0].url, /^https:\/\/storage\.test\/download\//);
  const out = await saveWorkerResult(db, { evidenceId: a, ...q, findings: [{ hazardType: 'electrical', riskLevel: 'high', reason: 'Exposed wires at the panel' }] });
  assert.equal(out.suggestions, 1);
  await saveWorkerResult(db, { evidenceId: a, ...q, findings: [{ hazardType: 'electrical', riskLevel: 'high', reason: 'again' }] });
  await saveWorkerResult(db, { evidenceId: b, ...q, error: 'model timed out' });
  assert.deepEqual((await hazardQueue(db, fakeStorage, q)).photos, [], 'a failed photo waits before it is tried again');
  await db.query(`update hazard_checks set created_at = now() - interval '31 minutes' where status = 'failed'`);
  assert.deepEqual((await hazardQueue(db, fakeStorage, q)).photos.map((p) => p.evidenceId), [b], 'then it is tried again');
  assert.equal((await hazardQueue(db, fakeStorage, { ...q, version: '8' })).photos.length, 2, 'a new model version checks everything again');
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from hazard_suggestions where evidence_id = $1`, [a]);
  assert.equal(n, 1, 'saved once');
  assert.equal((await hazardSummary(as(db, IDS.supervisor), { projectId: P })).overnight, 1);
  await assert.rejects(saveWorkerResult(db, { evidenceId: a, level: 'deep', model: 'x', version: '1', findings: [{ nope: 1 }] }), /answer format/);
});

test('accuracy: right, missed and high-risk missed per model', async () => {
  const db = await createTestDb();
  const m = fake('baseline', [edge]);
  const p1 = await placedPhoto(db), p2 = await placedPhoto(db), p3 = await placedPhoto(db);
  const s1 = (await checkPhoto(as(db, IDS.workerA), { evidenceId: p1 }, { fast: m })).suggestions[0];
  const s2 = (await checkPhoto(as(db, IDS.workerA), { evidenceId: p2 }, { fast: m })).suggestions[0];
  await checkPhoto(as(db, IDS.workerA), { evidenceId: p3 }, { fast: fake('baseline', []) });
  await acceptSuggestion(as(db, IDS.supervisor), { suggestionId: s1.id });
  await dismissSuggestion(as(db, IDS.supervisor), { suggestionId: s2.id, reason: 'not_a_hazard' });
  // The crew reports an electrical hazard (high) on p3, which the model had checked and found nothing on.
  await createDraft(as(db, IDS.workerB), {
    clientId: cid(), projectId: P, type: 'safety_observation', locationId: IDS.room216, description: 'Live wires',
    origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [p3], fields: { hazard_type: 'electrical', risk_level: 'high' },
  });
  const acc = await hazardAccuracy(as(db, IDS.supervisor), { projectId: P });
  assert.equal(acc.models.length, 1);
  const r = acc.models[0];
  assert.deepEqual([r.photos, r.suggestions, r.accepted, r.dismissed, r.waiting, r.missed, r.high_missed], [3, 2, 1, 1, 0, 1, 1]);
  assert.deepEqual(acc.types, [{ hazard_type: 'fall', suggested: 2, accepted: 1, dismissed: 1 }]);
  assert.deepEqual(acc.reasons, [{ reason: 'not_a_hazard', n: 1 }]);
  await assert.rejects(hazardAccuracy(as(db, IDS.workerA), { projectId: P }), /supervisors/);
});

test('a photo that keeps failing is tried at most 3 times', async () => {
  const db = await createTestDb();
  const a = await placedPhoto(db);
  const q = { level: 'deep' as const, model: 'multi-agent', version: '7' };
  for (let i = 0; i < 3; i++) {
    assert.equal((await hazardQueue(db, fakeStorage, q)).photos.length, 1, `try ${i + 1}`);
    await saveWorkerResult(db, { evidenceId: a, ...q, error: 'broken' });
    await db.query(`update hazard_checks set created_at = now() - interval '2 hours'`);
  }
  assert.equal((await hazardQueue(db, fakeStorage, q)).photos.length, 0);
});
