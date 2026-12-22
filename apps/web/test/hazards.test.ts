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
