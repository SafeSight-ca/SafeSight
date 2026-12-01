/** Phase 8, part 2: step-by-step checklists. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { createEvidence } from '../lib/services/evidence';
import { getRecord } from '../lib/services/records';
import { answerStep, getRun, listRuns, listTemplates, startChecklist } from '../lib/services/checklists';
import type { Db } from '../lib/db';

const P = IDS.project;
const photo = async (db: Db, user: string) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;

test('door commissioning: steps in order, a failed step becomes a deficiency draft, the run completes', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const { templates } = await listTemplates(as(db, A), { projectId: P, assetId: IDS.d214a });
  assert.deepEqual(templates.map((t) => t.definition.title).sort(), ['Door commissioning', 'Fire door inspection']);
  await assert.rejects(startChecklist(as(db, A), { projectId: P, assetId: IDS.d214a, checklist: 'the door checklist' }), /which checklist: .*Door commissioning.*Fire door inspection|which checklist: .*Fire door inspection.*Door commissioning/);

  let { run, resumed } = await startChecklist(as(db, A), { projectId: P, assetId: IDS.d214a, checklist: 'commissioning' });
  assert.equal(resumed, false);
  assert.equal(run.assetTag, 'D214A');
  assert.deepEqual(run.progress, { done: 0, total: 6 });
  assert.equal(run.next?.id, 'closer_installed');

  // Pass; then a reading below the minimum fails by itself and creates a deficiency.
  run = (await answerStep(as(db, A), { runId: run.id, result: 'pass' })).run;
  assert.equal(run.next?.id, 'closing_time');
  await assert.rejects(answerStep(as(db, A), { runId: run.id, result: 'pass' }), /a number is needed in s/);
  const slow = await answerStep(as(db, A), { runId: run.id, value: 3 });
  assert.equal(slow.step.result, 'fail');
  assert.ok(slow.createdRecordId);
  assert.deepEqual(slow.missing, ['photo'], 'capture first: the draft is saved and asks for the photo');
  const d1 = await getRecord(as(db, A), { recordId: slow.createdRecordId! });
  assert.equal((d1.record as { description: string }).description, 'Door commissioning failed: Closing time from 90 degrees: 5 seconds or more (measured 3 s)');
  assert.equal((d1.record as { asset_id: string }).asset_id, IDS.d214a);

  // A fail with a photo: the deficiency carries the photo and the note.
  const ph = await photo(db, A);
  const latch = await answerStep(as(db, A), { runId: run.id, result: 'fail', note: 'Strike plate is misaligned', evidenceId: ph });
  const d2 = await getRecord(as(db, A), { recordId: latch.createdRecordId! });
  assert.deepEqual(latch.missing, []);
  assert.match((d2.record as { description: string }).description, /Latch engages.*Strike plate is misaligned/);
  assert.deepEqual((d2.evidence as Array<{ id: string }>).map((e) => e.id), [ph]);

  await answerStep(as(db, A), { runId: run.id, result: 'pass' });                       // hinges
  await assert.rejects(answerStep(as(db, A), { runId: run.id }), /pass, fail or not applicable/);
  await answerStep(as(db, A), { runId: run.id, result: 'na' });                         // fire label
  await assert.rejects(answerStep(as(db, A), { runId: run.id }), /needs a photo/);       // final photo
  const last = await answerStep(as(db, A), { runId: run.id, evidenceId: await photo(db, A) });
  assert.equal(last.run.status, 'completed');
  assert.equal(last.run.fails, 2);
  assert.equal(last.run.next, null);
  await assert.rejects(answerStep(as(db, A), { runId: run.id, result: 'pass' }), /already answered/);

  // A correction is a new answer; the old one stays (append-only).
  const fixed = await answerStep(as(db, IDS.supervisor), { runId: run.id, stepId: 'closing_time', value: 6 });
  assert.equal(fixed.step.result, 'pass');
  assert.equal(fixed.step.corrected, true);
  assert.equal(fixed.run.fails, 1);
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from checklist_answers where run_id = $1 and step_id = 'closing_time'`, [run.id]);
  assert.equal(n, 2);
  await assert.rejects(db.query(`delete from checklist_answers where run_id = $1`, [run.id]), /append-only/);

  const { runs } = await listRuns(as(db, IDS.supervisor), { projectId: P });
  assert.deepEqual(runs.map((r) => [r.title, r.assetTag, r.status, r.progress.done, r.fails]), [['Door commissioning', 'D214A', 'completed', 6, 1]]);
});

test('one open run per door: a second person continues it; a stranger cannot see it', async () => {
  const db = await createTestDb();
  const first = await startChecklist(as(db, IDS.workerA), { projectId: P, assetId: IDS.d214b, checklist: 'door commissioning' });
  await answerStep(as(db, IDS.workerA), { runId: first.run.id, result: 'pass' });
  // No name: the checklist already open on this door is the one.
  const second = await startChecklist(as(db, IDS.workerB), { projectId: P, assetId: IDS.d214b });
  assert.equal(second.resumed, true);
  assert.equal(second.run.id, first.run.id);
  assert.equal(second.run.next?.id, 'closing_time');
  await assert.rejects(startChecklist(as(db, IDS.workerA), { projectId: P, assetId: IDS.d214b, checklist: 'fire alarm test' }), /no checklist "fire alarm test"/);
  await assert.rejects(getRun(as(db, IDS.stranger), { runId: first.run.id }), /not a member/);
});

test('a room checklist: the safety walk needs the room, not a door; a failed step is a safety observation with its fields set', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await assert.rejects(startChecklist(as(db, A), { projectId: P, checklist: 'safety walk' }), (e: { details?: { need?: string } }) => e.details?.need === 'location');
  const { run } = await startChecklist(as(db, A), { projectId: P, locationId: IDS.room216, checklist: 'safety walk' });
  assert.equal(run.assetTag, null);
  assert.match(run.locationPath, /Room 216$/);
  assert.equal(run.title, 'Daily safety walk');

  await answerStep(as(db, A), { runId: run.id, result: 'pass' });                        // walkways
  const edge = await answerStep(as(db, A), { runId: run.id, result: 'fail', note: 'No guardrail at the stair', evidenceId: await photo(db, A) });
  const obs = await getRecord(as(db, A), { recordId: edge.createdRecordId! });
  const rec = obs.record as { type: string; asset_id: string | null; location_id: string; fields: Record<string, string> };
  assert.equal(rec.type, 'safety_observation');
  assert.equal(rec.asset_id, null);
  assert.equal(rec.location_id, IDS.room216);
  assert.deepEqual(rec.fields, { hazard_type: 'fall', risk_level: 'high' });
  assert.deepEqual(edge.missing, [], 'nothing is missing: the photo and both fields are there');

  // Standing at a door in the same room, "continue the checklist" still finds the room's open walk.
  const again = await startChecklist(as(db, IDS.workerB), { projectId: P, locationId: IDS.room216, assetId: IDS.d216a });
  assert.equal(again.resumed, true);
  assert.equal(again.run.id, run.id);
  // One open walk per room, but another room gets its own.
  const other = await startChecklist(as(db, A), { projectId: P, locationId: IDS.room214, checklist: 'daily safety walk' });
  assert.notEqual(other.run.id, run.id);
});

test('fire door inspection: the gap under the door is a reading with a maximum; a wedged door is a fire hazard observation', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const { run } = await startChecklist(as(db, A), { projectId: P, assetId: IDS.d216a, checklist: 'fire door' });
  assert.equal(run.title, 'Fire door inspection');
  for (let i = 0; i < 3; i++) await answerStep(as(db, A), { runId: run.id, result: 'pass' });
  const gap = await answerStep(as(db, A), { runId: run.id, value: 25 });
  assert.equal(gap.step.result, 'fail');
  assert.match((await getRecord(as(db, A), { recordId: gap.createdRecordId! }) as { record: { description: string } }).record.description, /\(measured 25 mm\)/);
  await answerStep(as(db, A), { runId: run.id, result: 'pass' });                         // hardware
  await answerStep(as(db, A), { runId: run.id, result: 'na' });                           // seals
  const wedge = await answerStep(as(db, A), { runId: run.id, result: 'fail', evidenceId: await photo(db, A) });
  const r = (await getRecord(as(db, A), { recordId: wedge.createdRecordId! })).record as { type: string; fields: Record<string, string>; asset_id: string };
  assert.equal(r.type, 'safety_observation');
  assert.equal(r.fields.hazard_type, 'fire');
  assert.equal(r.asset_id, IDS.d216a);
  assert.deepEqual(wedge.missing, ['risk_level'], 'the worker is asked how serious it is');
});
