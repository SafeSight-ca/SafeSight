/** Phase 7: offline and sync. Captures sent later arrive once, keep their time, and get the right room. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { scriptedModel, type Step } from './support/scripted-model';
import { runAgentTurn, setAgentModelForTests } from '../lib/agent/agent';
import { createEvidence } from '../lib/services/evidence';
import { dismissOfflineCapture, fileOfflineCapture, listOfflineCaptures, myWaitingCount, registerOfflineCapture } from '../lib/services/offline';
import type { Db } from '../lib/db';

const P = IDS.project;
const A = IDS.workerA;
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

async function turn(db: Db, text: string, steps: Step[], extra: Partial<Parameters<typeof runAgentTurn>[1]> = {}) {
  const s = scriptedModel(steps);
  setAgentModelForTests(s.model);
  try {
    const out = await runAgentTurn(as(db, A, 'ai'), { projectId: P, text, ...extra });
    assert.ok(s.done(), 'the whole script was used');
    return { ...out, seen: s.seen };
  } finally { setAgentModelForTests(undefined); }
}
const toolOut = (seen: Awaited<ReturnType<typeof turn>>['seen'], step: number) => {
  const r = seen[step].toolResults.at(-1)!.output as { value?: Record<string, unknown> };
  return (r.value ?? r) as Record<string, unknown>;
};

/** What the phone sends when the signal is back: the photo and voice note (taken at `at`), then the capture. */
async function sendFromOutbox(db: Db, at: string, words: string | null, room?: { locationId?: string; assetId?: string; locationSource?: 'qr_scanned' | 'voice_confirmed' }) {
  const w = as(db, A);
  const photo = (await createEvidence(w, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg', capturedAt: at })).evidence.id as string;
  const voice = words === null ? undefined
    : (await createEvidence(w, { clientId: cid(), projectId: P, kind: 'voice_note', transcript: words, capturedAt: at })).evidence.id as string;
  const clientId = cid();
  const out = await registerOfflineCapture(w, { projectId: P, clientId, photoEvidenceId: photo, voiceEvidenceId: voice, capturedAt: at, ...room });
  return { ...out, clientId, photo, voice };
}
const records = (db: Db) => db.query<{ id: string; location_id: string; asset_id: string | null; captured_at: Date; received_at: Date; location_source: string; description: string }>(
  'select id, location_id, asset_id, captured_at, received_at, location_source::text, description from records order by received_at');

test('the phone sends a capture twice (a retry): it is kept once, with its own time', async () => {
  const db = await createTestDb();
  const at = hoursAgo(2);
  const first = await sendFromOutbox(db, at, 'The closer on this door is broken');
  const again = await registerOfflineCapture(as(db, A), { projectId: P, clientId: first.clientId, photoEvidenceId: first.photo, voiceEvidenceId: first.voice, capturedAt: at });
  assert.deepEqual([again.captureId, again.created], [first.captureId, false]);
  const [row] = await db.query<{ n: number; captured_at: Date }>('select count(*)::int as n, min(captured_at) as captured_at from offline_captures');
  assert.equal(row.n, 1);
  assert.equal(new Date(row.captured_at).toISOString(), at);
  assert.equal((await myWaitingCount(as(db, A), { projectId: P })).waiting, 1);
  // Someone else's photo cannot be sent as mine; a capture needs a photo or a note.
  await assert.rejects(registerOfflineCapture(as(db, IDS.workerB), { projectId: P, clientId: cid(), photoEvidenceId: first.photo, capturedAt: at }), /your own/);
  await assert.rejects(registerOfflineCapture(as(db, A), { projectId: P, clientId: cid(), capturedAt: at }), /photo or a voice note/);
  await assert.rejects(registerOfflineCapture(as(db, A), { projectId: P, clientId: cid(), photoEvidenceId: first.photo, capturedAt: new Date(Date.now() + 3600_000).toISOString() }), /future/);
});

test('Safi goes through it: she asks the room (never the room the worker is in now), and the record keeps the time it was taken', async () => {
  const db = await createTestDb();
  const at = hoursAgo(2);
  const cap = await sendFromOutbox(db, at, 'The closer on this door is broken');
  // The worker is in Room 214 now.
  let r = await turn(db, '', [{ say: 'Room 214.' }], { qrCode: 'SS-LOC-L2-214' });
  assert.match(r.seen[0].system, /1 offline item\(s\) \(taken with no signal\) waiting to be filed/);
  r = await turn(db, 'Thanks.', [{ say: 'OK.' }]);
  assert.doesNotMatch(r.seen[0].system, /waiting to be filed/, 'told once');

  r = await turn(db, 'Go through my offline items.', [{ call: [['next_offline_capture', {}]] }, { say: 'At 9:00 you said the closer is broken. Which room was that?' }]);
  const out = toolOut(r.seen, 1);
  assert.equal(out.said, 'The closer on this door is broken');
  assert.equal(out.room, null);
  assert.equal(out.left, 0);
  assert.equal(r.state.location, undefined, 'not Room 214: it was taken somewhere else');
  assert.deepEqual([...(r.state.evidenceIds ?? [])].sort(), [cap.photo, cap.voice].sort(), 'its photo and note are ready for the draft');

  r = await turn(db, 'Room 216, door D216A.', [
    { call: [['find_location', { query: 'Room 216' }]] }, { say: 'Room 216, right?' },
  ]);
  r = await turn(db, 'Yes.', [
    { call: [['confirm_location', { locationId: IDS.room216 }]] },
    { call: [['find_asset', { query: 'D216A' }]] },
    { call: [['draft_record', { description: 'Door closer broken', origin: 'crew_identified' }]] },
    { say: 'Saved for D216A.' },
  ]);
  const made = (await records(db)).at(-1)!;
  assert.equal(made.location_id, IDS.room216);
  assert.equal(new Date(made.captured_at).toISOString(), at, 'the time it was taken, not when it arrived');
  assert.ok(new Date(made.received_at).getTime() > new Date(made.captured_at).getTime() + 3600_000);
  const linked = await db.query<{ evidence_id: string }>('select evidence_id from record_evidence where record_id = $1', [made.id]);
  for (const e of [cap.photo, cap.voice]) assert.ok(linked.some((l) => l.evidence_id === e), 'its photo and note are on the record');
  assert.equal((await myWaitingCount(as(db, A), { projectId: P })).waiting, 0, 'filed');
});

test('a room chosen on the phone at the time is used at once; "skip" leaves one for the supervisor', async () => {
  const db = await createTestDb();
  const first = await sendFromOutbox(db, hoursAgo(3), 'Hinge loose', { assetId: IDS.d214b, locationSource: 'qr_scanned' });
  const second = await sendFromOutbox(db, hoursAgo(2), null);
  let r = await turn(db, 'Go through them.', [{ call: [['next_offline_capture', {}]] }, { call: [['draft_record', { description: 'Hinge loose', origin: 'crew_identified' }]] }, { say: 'Saved for D214B. One more.' }]);
  assert.equal(toolOut(r.seen, 1).room, 'Room 214, D214B');
  assert.equal(toolOut(r.seen, 1).left, 1);
  const made = (await records(db)).at(-1)!;
  assert.deepEqual([made.location_id, made.asset_id, made.location_source], [IDS.room214, IDS.d214b, 'qr_scanned']);

  r = await turn(db, 'Next one.', [{ call: [['next_offline_capture', {}]] }, { say: 'A photo with no words. What is it?' }]);
  assert.equal(toolOut(r.seen, 1).said, '(no words, photo only)');
  r = await turn(db, 'Skip it.', [{ call: [['next_offline_capture', { skip: true }]] }, { say: 'OK.' }]);
  assert.match(r.seen[0].system, /Filing an offline item taken at/, 'Safi knows which item is open');
  assert.match(String(toolOut(r.seen, 1).say), /left it for your supervisor/);
  const { items } = await listOfflineCaptures(as(db, IDS.supervisor), { projectId: P });
  assert.deepEqual(items.map((i) => i.id), [second.captureId], 'only the skipped one waits, for the supervisor');
  assert.ok(first.captureId);
});

test('supervisors: see what nobody filed, make a draft from it, or dismiss it', async () => {
  const db = await createTestDb();
  const a = await sendFromOutbox(db, hoursAgo(5), 'Exit sign is out');
  const b = await sendFromOutbox(db, hoursAgo(4), 'Test photo');
  await assert.rejects(listOfflineCaptures(as(db, A), { projectId: P }), /for supervisors/);
  await assert.rejects(fileOfflineCapture(as(db, A), { captureId: a.captureId, type: 'deficiency', locationId: IDS.room214 }), /only a supervisor/);
  const sup = as(db, IDS.supervisor);
  assert.equal((await listOfflineCaptures(sup, { projectId: P })).items.length, 2);

  const out = await fileOfflineCapture(sup, { captureId: a.captureId, type: 'deficiency', locationId: IDS.room214 });
  const made = (await records(db)).find((x) => x.id === out.recordId)!;
  assert.deepEqual([made.description, made.location_source], ['Exit sign is out', 'reviewer_corrected']);
  assert.ok(Math.abs(new Date(made.captured_at).getTime() - (Date.now() - 5 * 3600_000)) < 60_000, 'taken 5 hours ago');

  assert.deepEqual(await dismissOfflineCapture(as(db, A), { captureId: b.captureId, reason: 'test' }), { dismissed: true }, 'the owner can dismiss their own');
  assert.equal((await listOfflineCaptures(sup, { projectId: P })).items.length, 0);
});
