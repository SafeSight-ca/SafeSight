/** Hazard identification step 5: Watch mode (Safi speaks up after a photo), with a scripted model and fake hazard models. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { scriptedModel, type Step } from './support/scripted-model';
import { runAgentTurn, setAgentModelForTests } from '../lib/agent/agent';
import { createEvidence } from '../lib/services/evidence';
import { setHazardModelsForTests, type HazardModel } from '../lib/hazards/models';
import type { Finding } from '../lib/hazards/findings';
import { setMyWatchMode, setWatchAllowed, watchOverview, watchStatus } from '../lib/services/watch-mode';
import type { Db } from '../lib/db';

const P = IDS.project;
const A = IDS.workerA;
const ADMIN = IDS.workerB;
const newDb = async () => {
  const db = await createTestDb();
  await db.query(`update project_members set role = 'admin' where user_id = $1`, [ADMIN]);
  return db;
};
async function turn(db: Db, user: string, text: string, steps: Step[], extra: Partial<Parameters<typeof runAgentTurn>[1]> = {}) {
  const s = scriptedModel(steps);
  setAgentModelForTests(s.model);
  try {
    const out = await runAgentTurn(as(db, user, 'ai'), { projectId: P, text, ...extra });
    assert.ok(s.done(), 'the whole script was used');
    return { ...out, seen: s.seen };
  } finally { setAgentModelForTests(undefined); }
}
const photo = async (db: Db, user = A) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
const model = (findings: Finding[]): HazardModel => ({ name: 'fake', version: '1', check: async () => findings });
const edge: Finding = { hazardType: 'fall', riskLevel: 'high', certainty: 'likely', reason: 'Open edge with no guardrail' };
const cords: Finding = { hazardType: 'slip_trip', riskLevel: 'low', certainty: 'possible', reason: 'Cords across the walkway' };
const wires: Finding = { hazardType: 'electrical', riskLevel: 'medium', certainty: 'possible', reason: 'Loose wires at the panel' };
const withModels = async <T>(findings: Finding[], fn: () => Promise<T>) => {
  setHazardModelsForTests({ fast: model(findings), standard: model(findings) });
  try { return await fn(); } finally { setHazardModelsForTests(undefined); }
};
const records = async (db: Db) => db.query<{ type: string; origin: string; fields: Record<string, string> }>('select type, origin, fields from records order by received_at');
/** An admin allows it as a test (no model has passed the gate in a fresh database). */
const allow = (db: Db) => setWatchAllowed(as(db, ADMIN), { projectId: P, allowed: true, beforeGate: true });

test('allowing: admins only, the gate (or a test on purpose), and stopping turns it off for everyone', async () => {
  const db = await newDb();
  await assert.rejects(setMyWatchMode(as(db, A), { projectId: P, on: true }), /not allowed on this project yet/);
  await assert.rejects(setWatchAllowed(as(db, IDS.supervisor), { projectId: P, allowed: true, beforeGate: true }), /only an admin/);
  await assert.rejects(setWatchAllowed(as(db, ADMIN, 'ai'), { projectId: P, allowed: true, beforeGate: true }), /only a person/);
  await assert.rejects(setWatchAllowed(as(db, ADMIN), { projectId: P, allowed: true }), /gate/);
  assert.deepEqual(await allow(db), { allowed: true, beforeGate: true });

  assert.deepEqual(await setMyWatchMode(as(db, A), { projectId: P, on: true }), { allowed: true, mine: true, on: true });
  await setMyWatchMode(as(db, A), { projectId: P, on: true }); // twice: logged once
  let o = await watchOverview(as(db, IDS.supervisor), { projectId: P });
  assert.equal(o.onNow.length, 1);
  assert.equal(o.changes.filter((c) => c.what === 'turned on').length, 1);
  assert.ok(o.changes.some((c) => c.what === 'allowed as a test'));

  await setWatchAllowed(as(db, ADMIN), { projectId: P, allowed: false });
  assert.deepEqual(await watchStatus(db, P, A), { allowed: false, mine: false, on: false });
  o = await watchOverview(as(db, IDS.supervisor), { projectId: P });
  assert.equal(o.onNow.length, 0);
  assert.ok(o.changes.some((c) => c.what === 'turned off' && c.by !== c.who), 'the switch-off is logged as done by the admin');
  await assert.rejects(watchOverview(as(db, A), { projectId: P }), /supervisors and admins/);
});

test('by voice: "watch mode on" works only when allowed, and the reply says what it does', async () => {
  const db = await newDb();
  let r = await turn(db, A, 'Watch mode on.', [{ call: [['set_watch_mode', { on: true }]] }, { say: 'Not allowed yet.' }]);
  assert.equal(r.toolCalls[0].code, 'NOT_ALLOWED');
  assert.equal(r.watch, false);
  assert.match(r.seen[0].system, /Safety watch: off \(not allowed on this project yet/);
  await allow(db);
  r = await turn(db, A, 'Watch mode on.', [{ call: [['set_watch_mode', { on: true }]] }, { say: 'Safety watch is on.' }]);
  assert.equal(r.toolCalls[0].ok, true);
  assert.equal(r.watch, true, 'the phone learns the new mode from this reply');
  r = await turn(db, A, 'Thanks.', [{ say: 'OK.' }]);
  assert.match(r.seen[0].system, /Safety watch: on\./);
  r = await turn(db, A, 'Stop watching.', [{ call: [['set_watch_mode', { on: false }]] }, { say: 'Off.' }]);
  assert.equal(r.watch, false);
});

test('in Watch mode Safi asks about one hazard after a photo; a yes makes a crew-accepted draft', async () => {
  const db = await newDb();
  await allow(db);
  await setMyWatchMode(as(db, A), { projectId: P, on: true });
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db);
  const r = await withModels([cords, wires, edge], () => turn(db, A, 'Door closer is broken.', [{ say: 'Saved the photo.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.match(r.message.speak, /^Saved the photo\. Also, in your photo I see a possible fall from height hazard: open edge with no guardrail\. Should I report it\?$/);
  assert.equal(r.state.pendingHazards?.watch, true);
  assert.equal(r.state.pendingHazards?.items.length, 1, 'one hazard per photo, the highest risk');

  const r2 = await turn(db, A, 'Yes.', [{ call: [['report_hazard', {}]] }, { say: 'Reported.' }]);
  assert.match(r2.seen[0].system, /You asked \(safety watch\) if you should report a possible hazard/);
  assert.equal(r2.toolCalls[0].ok, true);
  const made = (await records(db)).at(-1)!;
  assert.deepEqual([made.type, made.origin, made.fields.hazard_type], ['safety_observation', 'ai_suggested_crew_accepted', 'fall']);
  // The other suggestions stay for the supervisor (not asked, so not "not chosen").
  const left = await db.query<{ hazard_type: string; status: string }>(`select hazard_type, status from hazard_suggestions where hazard_type <> 'fall' order by hazard_type`);
  assert.deepEqual(left.map((s) => s.status), ['new', 'new']);
});

test('Watch mode does not nag: low risk only, Quiet mode, check this area, the same photo, or "later"', async () => {
  const db = await newDb();
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  // Quiet mode (not allowed, not on): nothing added.
  let ph = await photo(db);
  let r = await withModels([edge], () => turn(db, A, 'Photo.', [{ say: 'Saved.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.message.speak, 'Saved.');

  await allow(db);
  await setMyWatchMode(as(db, A), { projectId: P, on: true });
  ph = await photo(db);
  r = await withModels([cords], () => turn(db, A, 'Photo.', [{ say: 'Saved.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.message.speak, 'Saved.', 'low risk: not mentioned');

  ph = await photo(db);
  r = await withModels([edge], () => turn(db, A, 'Check this area.', [{ call: [['check_area', {}]] }, { say: '1. Possible open edge. Should I report it?' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.message.speak, '1. Possible open edge. Should I report it?', 'check this area already read it out');
  r = await turn(db, A, 'Later.', [{ call: [['dismiss_hazard', { later: true }]] }, { say: 'OK.' }]);
  assert.equal(r.toolCalls[0].ok, true);
  const [s] = await db.query<{ status: string }>('select status from hazard_suggestions where evidence_id = $1', [ph]);
  assert.equal(s.status, 'new', '"later" leaves it for the supervisor');

  // The worker reports the same hazard themselves: not mentioned again.
  ph = await photo(db);
  r = await withModels([edge], () => turn(db, A, 'Open edge here, high risk.', [
    { call: [['draft_record', { type: 'safety_observation', origin: 'crew_identified', description: 'Open edge', fields: { hazard_type: 'fall', risk_level: 'high' } }]] }, { say: 'Drafted.' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.toolCalls[0].tool, 'draft_record');
  assert.equal(r.message.speak, 'Drafted.');
});

test('when Safi is already asking something, the hazard waits for the next calm reply', async () => {
  const db = await newDb();
  await allow(db);
  await setMyWatchMode(as(db, A), { projectId: P, on: true });
  const ph = await photo(db);
  let r = await withModels([edge], () => turn(db, A, 'Photo.', [{ say: 'Which room are you in?' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.message.speak, 'Which room are you in?');
  assert.ok(r.state.watchQueued, 'kept for later');
  r = await turn(db, A, '', [{ say: 'Room 216, got it.' }], { qrCode: 'SS-LOC-L2-216' });
  assert.match(r.message.speak, /^Room 216, got it\. Also, in your photo I see a possible fall from height hazard/);
  assert.equal(r.state.watchQueued, undefined);
  r = await turn(db, A, 'No, that edge has a net.', [{ call: [['dismiss_hazard', { reason: 'net below' }]] }, { say: 'OK.' }]);
  assert.match(String(r.toolCalls[0].ok), /true/);
});

test('after many "no"s from this worker, Safi only mentions high risk', async () => {
  const db = await newDb();
  await allow(db);
  await setMyWatchMode(as(db, A), { projectId: P, on: true });
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  for (let i = 0; i < 4; i++) {
    const ph = await photo(db);
    const r = await withModels([wires], () => turn(db, A, 'Photo.', [{ say: 'Saved.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
    assert.match(r.message.speak, /electrical hazard/);
    await turn(db, A, 'No.', [{ call: [['dismiss_hazard', { reason: 'not a hazard' }]] }, { say: 'OK.' }]);
  }
  let ph = await photo(db);
  let r = await withModels([wires], () => turn(db, A, 'Photo.', [{ say: 'Saved.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.message.speak, 'Saved.', 'medium risk: no longer mentioned');
  ph = await photo(db);
  r = await withModels([edge], () => turn(db, A, 'Photo.', [{ say: 'Saved.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.match(r.message.speak, /fall from height hazard/, 'high risk: still mentioned');
});

test('"Check or record?" -> "check": the photo from the reply before is checked, with no extra Watch mode question', async () => {
  const db = await newDb();
  await allow(db);
  await setMyWatchMode(as(db, A), { projectId: P, on: true });
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db);
  const load: Finding = { hazardType: 'struck_by', riskLevel: 'high', certainty: 'likely', reason: 'A heavy pipe hangs over the trench while workers stand close by' };
  let r = await withModels([load], () => turn(db, A, '', [{ say: 'I have the photo. Do you want me to check this area for hazards, or record it?' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.ok(r.state.watchQueued, 'Safi was asking: the hazard waits');
  r = await withModels([load], () => turn(db, A, 'check', [{ call: [['check_area', {}]] }, { say: '1. Possible struck-by hazard: a heavy pipe hangs over the trench. Should I report it?' }]));
  assert.equal(r.toolCalls[0].ok, true, 'the photo from the reply before is used');
  assert.equal(r.message.speak, '1. Possible struck-by hazard: a heavy pipe hangs over the trench. Should I report it?', 'no second question added');
  assert.equal(r.state.watchQueued, undefined);
  assert.equal(r.state.pendingHazards?.items.length, 1);
  r = await turn(db, A, 'Yes.', [{ call: [['report_hazard', {}]] }, { say: 'Reported.' }]);
  assert.equal(r.toolCalls[0].ok, true);
  assert.equal(r.message.speak, 'Reported.');
  // Two replies later the old photo is gone: "check" asks for a new one.
  await turn(db, A, 'Thanks.', [{ say: 'OK.' }]);
  r = await turn(db, A, 'Check again.', [{ call: [['check_area', {}]] }, { say: 'Take a new photo.' }]);
  assert.equal(r.toolCalls[0].code, 'MISSING_FIELDS');
});

test('the Watch mode sentence keeps "a" small: "hazard: a heavy pipe"', async () => {
  const db = await newDb();
  await allow(db);
  await setMyWatchMode(as(db, A), { projectId: P, on: true });
  await turn(db, A, '', [{ say: 'Room 216.' }], { qrCode: 'SS-LOC-L2-216' });
  const ph = await photo(db);
  const load: Finding = { hazardType: 'struck_by', riskLevel: 'high', certainty: 'likely', reason: 'A heavy concrete pipe is suspended over the trench.' };
  const r = await withModels([load], () => turn(db, A, 'Photo.', [{ say: 'Saved.' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] }));
  assert.equal(r.message.speak, 'Saved. Also, in your photo I see a possible struck by hazard: a heavy concrete pipe is suspended over the trench. Should I report it?');
});
