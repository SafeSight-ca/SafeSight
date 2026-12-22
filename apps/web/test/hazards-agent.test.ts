/** Hazard identification step 3: Quiet mode on the glasses (Safi, with a scripted model and fake hazard models). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { scriptedModel, type Step } from './support/scripted-model';
import { runAgentTurn, setAgentModelForTests } from '../lib/agent/agent';
import { createEvidence } from '../lib/services/evidence';
import { setHazardModelsForTests, type HazardModel } from '../lib/hazards/models';
import type { Finding } from '../lib/hazards/findings';
import type { Db } from '../lib/db';

const P = IDS.project;
async function turn(db: Db, user: string, text: string, steps: Step[], extra: Partial<Parameters<typeof runAgentTurn>[1]> = {}) {
  const s = scriptedModel(steps);
  setAgentModelForTests(s.model);
  try {
    const out = await runAgentTurn(as(db, user, 'ai'), { projectId: P, text, ...extra });
    assert.ok(s.done(), 'the whole script was used');
    return { ...out, seen: s.seen };
  } finally { setAgentModelForTests(undefined); }
}
const toolOut = (seen: Awaited<ReturnType<typeof turn>>['seen'], step: number) => {
  const r = seen[step].toolResults.at(-1)!.output as { value?: Record<string, unknown> };
  return (r.value ?? r) as Record<string, unknown>;
};
/** A photo saved while the fake models are not set, so no background check runs. */
const photo = async (db: Db, user = IDS.workerA) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
const model = (findings: Finding[]): HazardModel => ({ name: 'fake', version: '1', check: async () => findings });
const edge: Finding = { hazardType: 'fall', riskLevel: 'high', certainty: 'likely', reason: 'Open edge with no guardrail' };
const cords: Finding = { hazardType: 'slip_trip', riskLevel: 'low', certainty: 'possible', reason: 'Cords across the walkway' };
const withModels = async <T>(findings: Finding[], fn: () => Promise<T>) => {
  setHazardModelsForTests({ fast: model(findings), standard: model(findings) });
  try { return await fn(); } finally { setHazardModelsForTests(undefined); }
};
const records = async (db: Db) => db.query<{ id: string; type: string; origin: string; fields: Record<string, string> }>('select id, type, origin, fields from records order by received_at');

test('"check this area": hazards read out, a yes in the next reply makes a crew-accepted draft', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db);
  const before = (await records(db)).length;
  const r = await withModels([cords, edge], () => turn(db, A, 'Safi, check this area.', [
    { call: [['check_area', {}]] }, { call: [['report_hazard', {}]] }, { say: 'I see a possible open edge. Should I report it?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  const out = toolOut(r.seen, 1) as { found: number; hazards: Array<{ hazard: string; risk: string }>; askFirst: string };
  assert.equal(out.found, 2);
  assert.deepEqual(out.hazards.map((h) => h.risk), ['high', 'low'], 'high risk first');
  assert.equal(r.toolCalls[1].ok, false, 'a yes in the same turn is refused');
  assert.equal((await records(db)).length, before, 'the photo alone makes no record');
  assert.deepEqual(r.state.evidenceIds ?? [], []);
  assert.match(r.seen[0].system, /Hazard checks \(the AI only suggests/);

  const r2 = await withModels([], () => turn(db, A, 'Yes, report the first one.', [{ call: [['report_hazard', { numbers: [1] }]] }, { say: 'Reported.' }]));
  assert.match(r2.seen[0].system, /Waiting for the worker's yes or no about the hazards you read out: 1\. fall \(high risk\)/);
  assert.equal(r2.toolCalls[0].ok, true);
  const made = (await records(db)).at(-1)!;
  assert.deepEqual([made.type, made.origin, made.fields.hazard_type, made.fields.risk_level], ['safety_observation', 'ai_suggested_crew_accepted', 'fall', 'high']);
  const sugg = await db.query<{ hazard_type: string; status: string; decided_by: string; dismiss_reason: string | null }>('select * from hazard_suggestions order by risk_level');
  assert.deepEqual(sugg.map((s) => [s.hazard_type, s.status]), [['fall', 'accepted'], ['slip_trip', 'dismissed']]);
  assert.equal(sugg[0].decided_by, A);
  assert.equal(r2.state.pendingHazards, undefined);
});

test('nothing found is never "safe"; a no is saved, but a high risk still reaches a supervisor', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  let r = await withModels([], () => turn(db, A, 'Any hazards here?', [{ call: [['check_area', {}]] }, { say: '...' }]));
  assert.equal(r.toolCalls[0].code, 'MISSING_FIELDS', 'no photo: asks for one');
  const p1 = await photo(db), p2 = await photo(db), p3 = await photo(db);
  r = await withModels([], async () => turn(db, A, 'Check this.', [{ call: [['check_area', {}]] }, { say: '...' }], { attachments: [{ evidenceId: p1, kind: 'photo' }] }));
  assert.match(String(toolOut(r.seen, 1).say), /does not mean it is safe/);

  r = await withModels([edge, cords], async () => turn(db, A, 'Check this.', [{ call: [['check_area', {}]] }, { say: 'Report them?' }], { attachments: [{ evidenceId: p2, kind: 'photo' }] }));
  r = await turn(db, A, 'No, that is a storage area.', [{ call: [['dismiss_hazard', { reason: 'storage area' }]] }, { say: 'OK.' }]);
  assert.match(String(toolOut(r.seen, 1).say), /supervisor will still take a look/);
  const sugg = await db.query<{ risk_level: string; status: string; dismiss_reason: string | null }>(`select risk_level, status, dismiss_reason from hazard_suggestions order by risk_level`);
  assert.deepEqual(sugg.map((s) => [s.risk_level, s.status, s.dismiss_reason]), [['high', 'new', null], ['low', 'dismissed', 'crew: storage area']]);

  // An unanswered read-out is dropped after one reply.
  r = await withModels([edge], async () => turn(db, A, 'Check this.', [{ call: [['check_area', {}]] }, { say: 'Report it?' }], { attachments: [{ evidenceId: p3, kind: 'photo' }] }));
  r = await turn(db, A, 'What time is it?', [{ say: 'Noon.' }]);
  assert.equal(r.state.pendingHazards, undefined);
  r = await turn(db, A, 'Yes.', [{ call: [['report_hazard', {}]] }, { say: '...' }]);
  assert.equal(r.toolCalls[0].ok, false);
});

test('second opinion: the worker says low risk, the photo looks high; Safi asks once and changes nothing', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db);
  const r = await withModels([edge], () => turn(db, A, 'Open edge by the stair, low risk.', [
    { call: [['draft_record', { description: 'Open edge by the stair', type: 'safety_observation', origin: 'crew_identified', fields: { hazard_type: 'fall', risk_level: 'low' } }]] },
    { say: 'It looks like it may be high risk. Change it?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.match(String(toolOut(r.seen, 1).secondOpinion), /may be high risk: Open edge with no guardrail\. Change it to high\?/);
  const rec = (await records(db)).at(-1)!;
  assert.equal(rec.fields.risk_level, 'low', 'nothing changed by the AI');
  assert.equal(rec.origin, 'crew_identified');

  // Same risk, or no checks: no second opinion.
  const ph3 = await photo(db);
  const r2 = await withModels([{ ...edge, riskLevel: 'low' }], async () => turn(db, A, 'Another one, low.', [
    { call: [['draft_record', { description: 'Edge', type: 'safety_observation', origin: 'crew_identified', fields: { hazard_type: 'fall', risk_level: 'low' } }]] }, { say: 'OK' },
  ], { attachments: [{ evidenceId: ph3, kind: 'photo' }] }));
  assert.equal(toolOut(r2.seen, 1).secondOpinion, undefined);
});

test('checklist: a pass with a photo the AI doubts is asked once before it is saved', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  await turn(db, A, 'Start the safety walk.', [{ call: [['start_checklist', { checklist: 'safety walk' }]] }, { say: 'Step 1.' }]);
  const answers = async () => db.query<{ result: string }>('select result from checklist_answers order by answered_at');
  const ph = await photo(db);
  let r = await withModels([edge], () => turn(db, A, 'Pass.', [{ call: [['answer_checklist_step', { result: 'pass' }]] }, { say: 'Still a pass?' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  const out = toolOut(r.seen, 1) as { notSaved: boolean; askFirst: string };
  assert.equal(out.notSaved, true);
  assert.match(out.askFirst, /may show a fall from height hazard: Open edge with no guardrail\. Still a pass\?/);
  assert.equal((await answers()).length, 0, 'not saved yet');
  r = await withModels([edge], () => turn(db, A, 'Yes, still a pass.', [{ call: [['answer_checklist_step', { result: 'pass', confirmed: true }]] }, { say: 'Next.' }]));
  assert.equal(r.toolCalls[0].ok, true);
  const saved = await db.query<{ result: string; evidence_id: string }>('select result, evidence_id from checklist_answers order by answered_at');
  assert.deepEqual(saved.map((a) => [a.result, a.evidence_id]), [['pass', ph]], 'saved once, with the earlier photo');

  // The worker changes it to a fail: saved as a fail with the photo.
  const ph2 = await photo(db);
  await withModels([edge], () => turn(db, A, 'Pass.', [{ call: [['answer_checklist_step', { result: 'pass' }]] }, { say: 'Still a pass?' }], { attachments: [{ evidenceId: ph2, kind: 'photo' }] }));
  r = await turn(db, A, 'No, it is a fail. No guardrail.', [{ call: [['answer_checklist_step', { result: 'fail', note: 'No guardrail' }]] }, { say: 'Saved.' }]);
  assert.equal(r.toolCalls[0].ok, true);
  const last = (await db.query<{ result: string; evidence_id: string }>('select result, evidence_id from checklist_answers order by answered_at')).at(-1)!;
  assert.deepEqual([last.result, last.evidence_id], ['fail', ph2]);
});

test('yes before the room is known (as in the first real try): the yes is kept and the hazards are saved once the room is confirmed', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const ph = await photo(db);
  // No room yet. "check this area" -> three hazards read out.
  await withModels([edge, cords, { ...edge, hazardType: 'struck_by', riskLevel: 'medium' }], () =>
    turn(db, A, 'check this area', [{ call: [['check_area', {}]] }, { say: 'Should I report them? You can say which.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  // "yes" -> no room: the tool asks for it and keeps the yes.
  let r = await turn(db, A, 'yes', [{ call: [['report_hazard', {}]] }, { say: 'Which room are you in?' }]);
  assert.equal(r.toolCalls[0].code, 'MISSING_FIELDS');
  assert.deepEqual(r.state.pendingHazards?.accepted, []);
  // "room 214 level 2" -> found, asked to confirm.
  r = await turn(db, A, 'room 214 level 2', [{ call: [['find_location', { query: 'Level 2 Room 214' }]] }, { say: 'Room 214 on Level 2, right?' }]);
  assert.ok(r.state.pendingHazards, 'still kept while the room is confirmed');
  assert.match(r.seen[0].system, /The worker said yes to reporting the hazards/);
  // "yes" -> the room is confirmed and the three hazards are saved right away.
  r = await turn(db, A, 'yes', [{ call: [['confirm_location', {}]] }, { say: 'Room confirmed. The 3 hazards are saved as drafts.' }]);
  const out = toolOut(r.seen, 1) as { hazardsReported: { drafts: number } };
  assert.equal(out.hazardsReported.drafts, 3);
  assert.equal(r.state.pendingHazards, undefined);
  const made = await records(db);
  assert.deepEqual(made.filter((m) => m.origin === 'ai_suggested_crew_accepted').map((m) => m.fields.hazard_type).sort(), ['fall', 'slip_trip', 'struck_by']);

  // A yes that never gets a room is dropped after a few replies.
  const ph2 = await photo(db);
  await withModels([edge], () => turn(db, IDS.workerB, 'check this area', [{ call: [['check_area', {}]] }, { say: 'Report it?' }], { attachments: [{ evidenceId: ph2, kind: 'photo' }] }));
  r = await turn(db, IDS.workerB, 'yes', [{ call: [['report_hazard', {}]] }, { say: 'Which room?' }]);
  for (let i = 0; i < 4; i++) r = await turn(db, IDS.workerB, 'hmm', [{ say: 'Which room?' }]);
  assert.equal(r.state.pendingHazards, undefined);
});

test('the worker can choose two of three: "report 1 and 3"', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db);
  const three: Finding[] = [edge, { ...edge, hazardType: 'struck_by', riskLevel: 'medium', reason: 'Pump hose can whip' }, cords];
  await withModels(three, () => turn(db, A, 'check this area', [{ call: [['check_area', {}]] }, { say: 'Which should I report?' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  const r = await turn(db, A, 'Report 1 and 3.', [{ call: [['report_hazard', { numbers: [3, 1] }]] }, { say: 'Two reported.' }]);
  assert.equal((toolOut(r.seen, 1) as { drafts: number }).drafts, 2);
  const made = (await records(db)).filter((m) => m.origin === 'ai_suggested_crew_accepted').map((m) => m.fields.hazard_type).sort();
  assert.deepEqual(made, ['fall', 'slip_trip']);
  const s = await db.query<{ hazard_type: string; status: string }>('select hazard_type, status from hazard_suggestions order by hazard_type');
  assert.deepEqual(s.map((x) => [x.hazard_type, x.status]), [['fall', 'accepted'], ['slip_trip', 'accepted'], ['struck_by', 'dismissed']]);
  assert.equal(r.state.pendingHazards, undefined, 'answered: nothing left waiting');
});
