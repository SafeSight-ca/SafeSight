/** Phase 8, part 1: a second workflow (safety observation) from a config file only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { scriptedModel, type Step } from './support/scripted-model';
import { runAgentTurn, setAgentModelForTests } from '../lib/agent/agent';
import { createEvidence } from '../lib/services/evidence';
import { createDraft, getRecord, submitForReview, transitionRecord, updateRecord } from '../lib/services/records';
import type { Db } from '../lib/db';

const P = IDS.project;
const photo = async (db: Db, user: string) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;

test('safety observation: no door needed, its own fields and its own lifecycle', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const ph = await photo(db, A);
  const { record, missingFields } = await createDraft(as(db, A), {
    clientId: cid(), projectId: P, type: 'safety_observation', locationId: IDS.room216, description: 'Open edge at the stair, no guardrail',
    origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [ph], fields: { hazard_type: 'Fall from height' },
  });
  const id = (record as { id: string }).id;
  assert.deepEqual(missingFields, ['risk_level'], 'no asset needed; the spoken label "Fall from height" is accepted');
  assert.equal((record as { fields: Record<string, string> }).fields.hazard_type, 'fall');

  await assert.rejects(updateRecord(as(db, A), { recordId: id, fields: { risk_level: 'extreme' } }), /Risk level must be one of: Low, Medium, High/);
  await assert.rejects(updateRecord(as(db, A), { recordId: id, fields: { colour: 'red' } }), /unknown field "colour"/);
  await assert.rejects(submitForReview(as(db, A), { recordId: id }), /required fields are missing/);
  const u = await updateRecord(as(db, A), { recordId: id, fields: { risk_level: 'High' } });
  assert.deepEqual(u.missingFields, []);
  await submitForReview(as(db, A), { recordId: id });

  // The deficiency events do not exist here; this workflow's own do.
  await assert.rejects(transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'approve', ownerId: IDS.contractor, dueDate: '2030-01-01' }), /unknown event "approve"/);
  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'assign_action', ownerId: IDS.contractor, dueDate: '2030-01-01', instruction: 'Install a guardrail' });
  const fix = await photo(db, IDS.contractor);
  await transitionRecord(as(db, IDS.contractor), { recordId: id, event: 'report_made_safe', evidenceId: fix });
  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'confirm_safe' });

  const rec = await getRecord(as(db, IDS.supervisor), { recordId: id });
  assert.equal((rec.record as { work_status: string }).work_status, 'closed');
  assert.equal(rec.typeLabel, 'Safety observation');
  assert.deepEqual(rec.fieldList.map((f) => [f.label, f.value]), [['Hazard type', 'Fall from height'], ['Risk level', 'High']]);
});

test('agent: picks the safety observation type, asks for the missing risk level, fills it in on the same draft', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const turn = async (text: string, steps: Step[], extra: Record<string, unknown> = {}) => {
    const s = scriptedModel(steps);
    setAgentModelForTests(s.model);
    try { return { ...(await runAgentTurn(as(db, A), { projectId: P, text, ...extra })), seen: s.seen }; } finally { setAgentModelForTests(undefined); }
  };
  await turn('', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db, A);
  let r = await turn('Capture this, there is an open edge at the stair with no guardrail.', [
    { call: [['capture_evidence', {}], ['draft_record', { type: 'safety_observation', description: 'Open edge at stair, no guardrail', origin: 'crew_identified', fields: { hazard_type: 'fall' } }]] },
    { say: 'Saved. How serious: low, medium or high?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  // The model was told about both record types and their fields.
  assert.match(r.seen[0].system, /safety_observation: Safety observation\. An unsafe condition/);
  assert.match(r.seen[0].system, /risk_level \(Risk level: low \| medium \| high\)/);
  assert.equal(r.toolCalls[1].ok, true);
  const out = (r.seen[1].toolResults.at(-1)!.output as { value: { missing: string[]; ask: string } }).value;
  assert.deepEqual(out.missing, ['risk_level']);
  assert.equal(out.ask, 'How serious: low, medium or high?');

  r = await turn('High.', [
    { call: [['update_record', { fields: { risk_level: 'high' } }]] },
    { call: [['submit_for_review', {}]] },
    { say: 'Sent for review as a high-risk fall hazard.' },
  ]);
  assert.deepEqual(r.toolCalls.map((c) => c.ok), [true, true]);
  const rec = await getRecord(as(db, A), { recordId: r.state.recordId! });
  assert.equal((rec.record as { type: string }).type, 'safety_observation');
  assert.equal((rec.record as { asset_id: string | null }).asset_id, null);

  // A made-up type is refused with the list of real ones.
  const bad = await turn('Capture this, a broken window.', [
    { call: [['draft_record', { type: 'window_issue', description: 'Broken window', origin: 'crew_identified' }]] },
    { say: 'Is this a defect or a safety hazard?' },
  ], { attachments: [{ evidenceId: await photo(db, A), kind: 'photo' }] });
  assert.equal(bad.toolCalls[0].code, 'INVALID');
  assert.match(String(bad.toolCalls[0].detail), /deficiency, safety_observation/);
});
