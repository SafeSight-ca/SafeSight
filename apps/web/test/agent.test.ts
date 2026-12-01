/** Phase 4: the agent, driven by a scripted model. Checks the tools, the rules and the memory between turns. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { scriptedModel, type Step } from './support/scripted-model';
import { runAgentTurn, setAgentModelForTests } from '../lib/agent/agent';
import { agentRequest } from '../lib/agent/turn';
import { createEvidence } from '../lib/services/evidence';
import { createDraft, getRecord, transitionRecord } from '../lib/services/records';
import type { Transcriber } from '../lib/voice/transcriber';
import type { Db } from '../lib/db';
import { setAuthenticatorForTests } from '../lib/http';
import { AppError } from '../lib/errors';
import * as agentRoute from '../app/api/projects/[projectId]/agent/route';

const P = IDS.project;

async function turn(db: Db, user: string, text: string, steps: Step[], extra: Partial<Parameters<typeof runAgentTurn>[1]> = {}) {
  const s = scriptedModel(steps);
  setAgentModelForTests(s.model);
  try {
    const out = await runAgentTurn(as(db, user), { projectId: P, text, ...extra });
    assert.ok(s.done(), 'the whole script was used');
    return { ...out, seen: s.seen };
  } finally {
    setAgentModelForTests(undefined);
  }
}
const photo = async (db: Db, user = IDS.workerA) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
/** What the newest tool result said, as the model saw it before model step `step`. */
const toolOut = (seen: Awaited<ReturnType<typeof turn>>['seen'], step: number) => {
  const r = seen[step].toolResults.at(-1)!.output as { value?: Record<string, unknown> };
  return (r.value ?? r) as Record<string, unknown>;
};

test('door D214A by text: confirm the room, pick the door, read the spec, capture, draft, submit', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;

  // 1. The room is found, then confirmed only after "yes".
  let r = await turn(db, A, "I'm on Level 2, Room 214.", [
    { call: [['find_location', { query: 'Level 2, Room 214' }]] },
    { say: 'Room 214 on Level 2, right?' },
  ]);
  assert.match(r.seen[0].system, /Confirmed room: none yet/);
  assert.equal(r.state.pendingLocation?.id, IDS.room214);
  assert.equal(r.state.location, undefined, 'not active before the worker says yes');
  assert.deepEqual(r.message, { speak: 'Room 214 on Level 2, right?', display: 'Room 214 on Level 2, right?' });

  r = await turn(db, A, 'Yes.', [{ call: [['confirm_location', {}]] }, { say: 'OK, Room 214.' }]);
  assert.match(r.seen[0].system, /Waiting for the worker to confirm the room: Room 214/);
  assert.equal(r.state.location?.id, IDS.room214);
  assert.equal(r.state.location?.source, 'voice_confirmed');

  // 2. The door, then a document question answered from the current revision only.
  r = await turn(db, A, 'Work on door D214A.', [{ call: [['find_asset', { query: 'D214A' }]] }, { say: 'Door D214A.' }]);
  assert.equal(r.state.asset?.id, IDS.d214a);

  r = await turn(db, A, 'Which closer is specified here?', [
    { call: [['search_documents', { question: 'Which closer is specified for door D214A?' }]] },
    { say: 'The Door Hardware Schedule, Rev C, says ...' },
  ]);
  const passages = toolOut(r.seen, 1).passages as Array<{ revision: string; text: string }>;
  assert.ok(passages.length > 0);
  assert.ok(passages.every((p) => p.revision === 'Rev C'), 'only the current revision reaches the model');

  // 3. Capture first, then the draft. The record is crew-identified, on D214A, with the photo and the words.
  const ph = await photo(db);
  r = await turn(db, A, 'Capture this. The closer is missing.', [
    { call: [['capture_evidence', {}]] },
    { call: [['draft_record', { description: 'Door closer missing', origin: 'crew_identified' }]] },
    { call: [['submit_for_review', {}]] },
    { say: 'Saved for D214A: door closer missing. Sent for review.' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.deepEqual(r.toolCalls.map((c) => [c.tool, c.ok]), [['capture_evidence', true], ['draft_record', true], ['submit_for_review', true]]);
  const rec = await getRecord(as(db, IDS.supervisor), { recordId: r.state.recordId! });
  const rr = rec.record as Record<string, unknown>;
  assert.equal(rr.work_status, 'draft');
  assert.equal(rr.origin, 'crew_identified');
  assert.equal(rr.asset_id, IDS.d214a);
  assert.equal(rr.location_source, 'voice_confirmed');
  assert.deepEqual((rec.evidence as Array<{ kind: string }>).map((e) => e.kind).sort(), ['photo', 'voice_note'], 'the photo and the typed words are on the record');
  // History says the agent did it, on behalf of Worker A.
  const created = (rec.history as Array<{ event: string; actor_type: string; by_user: string }>).find((h) => h.event === 'record_created')!;
  assert.equal(created.actor_type, 'ai');
  assert.equal(created.by_user, A);
});

test('memory between turns: same session, then a new one after a long pause or on request', async () => {
  const db = await createTestDb();
  const a = await turn(db, IDS.workerA, 'Room 214', [{ call: [['find_location', { query: 'Room 214' }]] }, { say: 'Room 214, right?' }]);
  const b = await turn(db, IDS.workerA, 'yes', [{ call: [['confirm_location', {}]] }, { say: 'OK.' }]);
  assert.equal(a.sessionId, b.sessionId);
  // The model sees the earlier turns.
  const c = await turn(db, IDS.workerA, 'and now?', [{ say: 'Still Room 214.' }]);
  assert.equal(c.sessionId, a.sessionId);
  // Another person has their own session.
  const other = await turn(db, IDS.workerB, 'hi', [{ say: 'Hi.' }]);
  assert.notEqual(other.sessionId, a.sessionId);
  assert.match(other.seen[0].system, /Confirmed room: none yet/);
  // A new visit starts clean.
  const d = await turn(db, IDS.workerA, 'new day', [{ say: 'Which room are you in?' }], { newSession: true });
  assert.notEqual(d.sessionId, a.sessionId);
  assert.equal(d.state.location, undefined);
  await db.query(`update agent_sessions set updated_at = now() - interval '4 hours' where id = $1`, [d.sessionId]);
  const e = await turn(db, IDS.workerA, 'hello', [{ say: 'Hi.' }]);
  assert.notEqual(e.sessionId, d.sessionId, 'after a long pause the next turn is a new conversation');
});

test('rules the backend holds even if the model tries: a reviewer-only event is refused, an unasked room cannot be confirmed', async () => {
  const db = await createTestDb();
  const sup = IDS.supervisor;
  // A reviewer talking to the agent still cannot make the agent request evidence (agent_allowed is false).
  await turn(db, sup, 'Room 214', [{ call: [['find_location', { query: 'Room 214' }]] }, { say: 'Room 214, right?' }]);
  await turn(db, sup, 'yes', [{ call: [['confirm_location', {}]] }, { say: 'OK' }]);
  const r = await turn(db, sup, 'Note: closer loose', [
    { call: [['capture_evidence', {}]] },
    { call: [['draft_record', { description: 'Closer loose', origin: 'crew_identified' }]] },
    { call: [['request_evidence', { instruction: 'close-up please' }]] },
    { say: 'A supervisor must request photos on the dashboard.' },
  ]);
  assert.deepEqual(r.toolCalls.map((c) => [c.tool, c.ok, c.code]), [['capture_evidence', true, undefined], ['draft_record', true, undefined], ['request_evidence', false, 'NOT_ALLOWED']]);
  assert.match(String(toolOut(r.seen, 3).detail), /agent cannot request_evidence/);
  const rec = await getRecord(as(db, sup), { recordId: r.state.recordId! });
  assert.equal((rec.record as { work_status: string }).work_status, 'draft');

  // Confirming a room nobody asked about is refused.
  const x = await turn(db, IDS.workerB, 'yes', [{ call: [['confirm_location', { locationId: IDS.room216 }]] }, { say: 'Which room are you in?' }]);
  assert.equal(x.toolCalls[0].code, 'INVALID');
  assert.equal(x.state.location, undefined);
});

test('capture first: no room yet, the evidence is saved and the draft waits; a door in another room is questioned', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const ph = await photo(db);
  let r = await turn(db, A, 'Capture this, hinge is broken', [
    { call: [['capture_evidence', { note: 'hinge is broken' }]] },
    { call: [['draft_record', { description: 'Hinge broken', origin: 'crew_identified' }]] },
    { say: 'Saved the photo. Which room is this?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.deepEqual(r.toolCalls.map((c) => [c.tool, c.ok, c.code]), [['capture_evidence', true, undefined], ['draft_record', false, 'MISSING_FIELDS']]);
  assert.equal(toolOut(r.seen, 2).ask, 'Which room is this?');
  assert.equal(r.state.evidenceIds?.length, 2, 'photo and note kept for the draft');

  // QR scan confirms the room without a question; then the draft is made with the saved evidence.
  r = await turn(db, A, '', [
    { call: [['draft_record', { description: 'Hinge broken', origin: 'crew_identified' }]] },
    { say: 'Saved in Room 214. Which door is this?' },
  ], { qrCode: 'SS-LOC-L2-214' });
  assert.match(r.seen[0].system, /just scanned the QR code of Room 214/);
  assert.equal(r.state.location?.source, 'qr_scanned');
  assert.deepEqual(toolOut(r.seen, 1).missing, ['asset']);
  assert.equal(toolOut(r.seen, 1).ask, 'Which door is this?');
  const rec = await getRecord(as(db, A), { recordId: r.state.recordId! });
  assert.equal((rec.record as { location_source: string }).location_source, 'qr_scanned');
  assert.equal((rec.evidence as unknown[]).length, 2);

  // The answer comes later: the door is set on the same record (History keeps it), then it can be submitted.
  r = await turn(db, A, "It's D214B", [
    { call: [['update_record', { assetQuery: 'D214B' }]] },
    { call: [['submit_for_review', {}]] },
    { say: 'D214B. Sent for review.' },
  ]);
  assert.deepEqual(r.toolCalls.map((c) => c.ok), [true, true]);
  assert.equal(((await getRecord(as(db, A), { recordId: r.state.recordId! })).record as { asset_id: string }).asset_id, IDS.d214b);

  // D216A is in Room 216: not silently accepted.
  r = await turn(db, A, 'door D216A', [{ call: [['find_asset', { query: 'D216A' }]] }, { say: 'D216A is in Room 216. Did you change rooms?' }]);
  assert.equal(r.toolCalls[0].code, 'CONFLICT');
  assert.equal(r.state.asset?.id, IDS.d214b, 'the active door did not change');
});

test('a retried turn never makes a second record; the requested photo goes back to review', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const ph = await photo(db);
  const script = (): Step[] => [
    { call: [['capture_evidence', {}]] },
    { call: [['draft_record', { description: 'Closer missing', origin: 'crew_identified' }]] },
    { say: 'Saved.' },
  ];
  await turn(db, A, '', [{ say: 'OK' }], { qrCode: 'SS-LOC-L2-214' });
  await turn(db, A, 'door D214A', [{ call: [['find_asset', { query: 'D214A' }]] }, { say: 'D214A.' }]);
  const first = await turn(db, A, 'capture this closer missing', script(), { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  const again = await turn(db, A, 'capture this closer missing', script(), { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.equal(again.state.recordId, first.state.recordId, 'same photo, same words: the same record');
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from records');
  assert.equal(n, 1);

  // The supervisor asks for a closer look; the worker's next photo answers it by voice.
  await transitionRecord(as(db, IDS.supervisor), { recordId: first.state.recordId!, event: 'request_evidence', instruction: 'Close-up of the door head', assignedTo: A });
  const ph2 = await photo(db);
  const r = await turn(db, A, 'here is the close-up', [
    { call: [['get_my_tasks', {}]] },
    { call: [['send_requested_photo', {}]] },
    { say: 'Sent. It is back with the supervisor.' },
  ], { attachments: [{ evidenceId: ph2, kind: 'photo' }] });
  assert.equal((toolOut(r.seen, 1).photoRequests as unknown[]).length, 1);
  assert.deepEqual(r.toolCalls.map((c) => c.ok), [true, true]);
  const rec = await getRecord(as(db, A), { recordId: first.state.recordId! });
  assert.equal((rec.record as { work_status: string }).work_status, 'draft');
});

test('voice: the /agent request transcribes first; a model failure still keeps the evidence and says so', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const ctx = as(db, A);
  const voice = (await createEvidence(ctx, { clientId: cid(), projectId: P, kind: 'voice_note', fileRef: `${P}/v/one.wav`, contentType: 'audio/wav' })).evidence.id as string;
  const ph = await photo(db);
  const prompts: (string | undefined)[] = [];
  const transcriber: Transcriber = { async transcribe(_a, o) { prompts.push(o.prompt); return { text: 'Capture this. The closer is missing.', model: 'fake' }; } };

  const s = scriptedModel([{ fail: 'gateway down' }]);
  setAgentModelForTests(s.model);
  try {
    const out = await agentRequest(ctx, () => transcriber, { projectId: P, voiceEvidenceId: voice, photoEvidenceId: ph });
    assert.equal(out.transcript, 'Capture this. The closer is missing.');
    assert.equal(out.degraded, true);
    assert.match(out.message.speak, /I saved it/);
  } finally {
    setAgentModelForTests(undefined);
  }
  // The transcript was stored on the evidence (once), and both files are still there.
  const [ev] = await db.query<{ transcript: string }>('select transcript from evidence where id = $1', [voice]);
  assert.equal(ev.transcript, 'Capture this. The closer is missing.');

  // A text turn never needs speech-to-text.
  const s2 = scriptedModel([{ say: 'Hi.' }]);
  setAgentModelForTests(s2.model);
  try {
    const out = await agentRequest(ctx, () => { throw new Error('no transcriber needed'); }, { projectId: P, text: 'hello' });
    assert.equal(out.message.speak, 'Hi.');
  } finally {
    setAgentModelForTests(undefined);
  }
});

test('HTTP: POST /agent checks input and answers with speak and the state', async () => {
  const db = await createTestDb();
  setAuthenticatorForTests(async (r) => {
    const u = r.headers.get('x-test-user');
    if (!u) throw new AppError('UNAUTHENTICATED', 'sign in first');
    return as(db, u);
  });
  const call = (body: unknown, user: string | null = IDS.workerA) => agentRoute.POST(
    new Request(`http://test/api/projects/${P}/agent`, { method: 'POST', headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user } : {}) }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ projectId: P }) });

  assert.equal((await call({ text: 'hi' }, null)).status, 401);
  assert.equal((await call({})).status, 400, 'nothing to say');
  assert.equal((await call({ text: 'hi' }, IDS.stranger)).status, 403, 'not a member of the project');

  const s = scriptedModel([{ call: [['find_location', { query: 'Room 214' }]] }, { say: 'Room 214 on Level 2, right?' }]);
  setAgentModelForTests(s.model);
  try {
    const res = await call({ text: 'Room 214' });
    assert.equal(res.status, 200);
    const out = await res.json();
    assert.equal(out.message.speak, 'Room 214 on Level 2, right?');
    assert.equal(out.state.pendingLocation.name, 'Room 214');
    assert.deepEqual(out.toolCalls.map((c: { tool: string }) => c.tool), ['find_location']);
  } finally {
    setAgentModelForTests(undefined);
  }
});

test('the tools the model sees are exactly the contract in packages/tools', async () => {
  const { TOOL_NAMES } = await import('@safesight/tools');
  const { agentTools } = await import('../lib/agent/tools');
  const db = await createTestDb();
  const names = Object.keys(agentTools({ ctx: as(db, IDS.workerA, 'ai'), projectId: P, state: {}, attachments: [], text: '', log: [] }));
  assert.deepEqual([...names].sort(), [...TOOL_NAMES].sort());
});

test('parallel tool calls in one step (as Haiku does): the draft still gets this turn\'s photo', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'OK' }], { qrCode: 'SS-LOC-L2-214' });
  await turn(db, A, 'door D214A', [{ call: [['find_asset', { query: 'D214A' }]] }, { say: 'D214A.' }]);
  const ph = await photo(db);
  const r = await turn(db, A, 'Capture this. The closer is missing.', [
    { call: [['capture_evidence', {}], ['draft_record', { description: 'Door closer missing', origin: 'crew_identified' }]] },
    { call: [['submit_for_review', {}]] },
    { say: 'Saved and sent for review.' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.deepEqual(r.toolCalls.map((c) => [c.tool, c.ok]), [['capture_evidence', true], ['draft_record', true], ['submit_for_review', true]]);
  const rec = await getRecord(as(db, A), { recordId: r.state.recordId! });
  assert.deepEqual((rec.evidence as Array<{ kind: string }>).map((e) => e.kind).sort(), ['photo', 'voice_note']);
  assert.deepEqual(r.state.evidenceIds ?? [], [], 'nothing left over for a later record');
});

test('draft_record even before capture_evidence keeps the photo; an answer about the open draft updates it, never a second draft', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'OK' }], { qrCode: 'SS-LOC-L2-214' });
  const ph = await photo(db);
  let r = await turn(db, A, 'Capture this, the hinge is loose.', [
    { call: [['draft_record', { description: 'Hinge loose', origin: 'crew_identified' }], ['capture_evidence', {}]] },
    { say: 'Saved. Which door is it?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  const first = r.state.recordId!;
  let rec = await getRecord(as(db, A), { recordId: first });
  assert.ok((rec.evidence as Array<{ kind: string }>).some((e) => e.kind === 'photo'), 'the photo is on the draft');

  // The model tries a second draft for the answer: refused, and told to update the open one.
  r = await turn(db, A, "It's D214B.", [
    { call: [['find_asset', { query: 'D214B' }]] },
    { call: [['draft_record', { description: 'Hinge loose', origin: 'crew_identified' }]] },
    { call: [['update_record', { assetQuery: 'D214B' }]] },
    { say: 'D214B, updated.' },
  ]);
  assert.deepEqual(r.toolCalls.map((c) => [c.tool, c.ok, c.code]), [['find_asset', true, undefined], ['draft_record', false, 'CONFLICT'], ['update_record', true, undefined]]);
  assert.equal(r.state.recordId, first);
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from records');
  assert.equal(n, 1);
  rec = await getRecord(as(db, A), { recordId: first });
  assert.equal((rec.record as { asset_id: string }).asset_id, IDS.d214b);
});

test('an answer saved as a note (as Haiku did) still updates the incomplete draft, and the note goes on it', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'OK' }], { qrCode: 'SS-LOC-L2-214' });
  const ph = await photo(db);
  const first = await turn(db, A, 'Capture this, the hinge is loose.', [
    { call: [['capture_evidence', {}], ['draft_record', { description: 'Hinge loose', origin: 'crew_identified' }]] },
    { say: 'Saved. Which door is it?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  const id = first.state.recordId!;

  const r = await turn(db, A, "It's D214B.", [
    { call: [['capture_evidence', {}], ['find_asset', { query: 'D214B' }], ['draft_record', { description: 'Hinge loose', origin: 'crew_identified' }]] },
    { call: [['update_record', { assetQuery: 'D214B' }]] },
    { call: [['submit_for_review', {}]] },
    { say: 'D214B. Sent for review.' },
  ]);
  assert.deepEqual(r.toolCalls.map((c) => [c.tool, c.ok, c.code]), [
    ['capture_evidence', true, undefined], ['find_asset', true, undefined], ['draft_record', false, 'CONFLICT'],
    ['update_record', true, undefined], ['submit_for_review', true, undefined],
  ]);
  assert.match(String(r.toolCalls[2].detail), /update_record/);
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from records');
  assert.equal(n, 1, 'no second draft');
  const rec = await getRecord(as(db, A), { recordId: id });
  assert.equal((rec.record as { asset_id: string }).asset_id, IDS.d214b);
  const notes = (rec.evidence as Array<{ kind: string; transcript: string | null }>).filter((e) => e.kind === 'voice_note').map((e) => e.transcript);
  assert.ok(notes.includes("It's D214B."), 'the answer is kept on the same record');
  assert.deepEqual(r.state.evidenceIds ?? [], []);

  // Once that draft is complete, a NEW problem with a new photo is a new draft (allowed).
  const ph2 = await photo(db);
  const next = await turn(db, A, 'Capture this, the lockset is broken.', [
    { call: [['capture_evidence', {}], ['draft_record', { description: 'Lockset broken', origin: 'crew_identified' }]] },
    { say: 'Saved.' },
  ], { attachments: [{ evidenceId: ph2, kind: 'photo' }] });
  assert.equal(next.toolCalls[1].ok, true);
  assert.notEqual(next.state.recordId, id);
});

test('checklist by voice: start on the active door, step by step; a failed step makes a draft and asks for its photo', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 214.' }], { qrCode: 'SS-LOC-L2-214' });
  // No door yet: the checklist asks which door.
  let r = await turn(db, A, 'Start the door checklist.', [{ call: [['start_checklist', { checklist: 'door commissioning' }]] }, { say: 'Which door is this checklist for?' }]);
  assert.equal(r.toolCalls[0].code, 'MISSING_FIELDS');
  await turn(db, A, 'D214A', [{ call: [['find_asset', { query: 'D214A' }]] }, { say: 'D214A.' }]);
  r = await turn(db, A, 'Start the door checklist.', [{ call: [['start_checklist', { checklist: 'door commissioning' }]] }, { say: 'Step 1 of 6: Is the closer installed and secure?' }]);
  const started = toolOut(r.seen, 1) as { title: string; next: { step: number; of: number; ask: string } };
  assert.equal(started.title, 'Door commissioning');
  assert.deepEqual(started.next, { step: 1, of: 6, ask: 'Is the closer installed and secure?' });
  assert.ok(r.state.checklistRunId);

  // The next turn's instructions carry the step to ask.
  r = await turn(db, A, 'Pass.', [{ call: [['answer_checklist_step', { result: 'pass' }]] }, { say: 'Step 2: how many seconds?' }]);
  assert.match(r.seen[0].system, /Checklist in progress: Door commissioning on D214A, 0 of 6 done\. Next step 1: "Is the closer installed and secure\?"/);
  assert.equal((toolOut(r.seen, 1) as { next: { step: number } }).next.step, 2);

  r = await turn(db, A, 'About three seconds.', [{ call: [['answer_checklist_step', { reading: 3 }]] }, { say: 'That fails. Take a photo of it.' }]);
  const out = toolOut(r.seen, 1) as { saved: { result: string }; createdDraft: string; askFirst: string };
  assert.equal(out.saved.result, 'fail');
  assert.equal(out.askFirst, 'Take a photo of it.');
  const draftId = r.state.recordId!;
  assert.ok(draftId);

  // The photo for the failure goes on that same draft (no second record).
  const ph = await photo(db);
  r = await turn(db, A, 'Here.', [{ call: [['capture_evidence', {}], ['update_record', {}]] }, { say: 'Added. Step 3: does the latch catch every time?' }], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.deepEqual(r.toolCalls.map((c) => c.ok), [true, true]);
  assert.equal((toolOut(r.seen, 1).onRecord as { photos: number }).photos, 1, 'the model is told what the record holds');
  const rec = await getRecord(as(db, A), { recordId: draftId });
  assert.ok((rec.evidence as Array<{ id: string }>).some((e) => e.id === ph));
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from records');
  assert.equal(n, 1);

  // A failure answered together with its photo: the photo goes to that step's draft, not to a later one.
  const ph2 = await photo(db);
  r = await turn(db, A, 'Fail, the strike plate is off.', [
    { call: [['capture_evidence', {}], ['answer_checklist_step', { result: 'fail', note: 'Strike plate is off' }]] }, { say: 'Saved as a deficiency. Step 4.' },
  ], { attachments: [{ evidenceId: ph2, kind: 'photo' }] });
  assert.deepEqual(r.state.evidenceIds ?? [], []);
  const latch = await getRecord(as(db, A), { recordId: r.state.recordId! });
  assert.deepEqual((latch.evidence as Array<{ id: string }>).map((e) => e.id), [ph2]);
});

test('the photo asked for after a failed step goes on its draft, even when the model repeats the answer (as Haiku did)', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  await turn(db, A, '', [{ say: 'Room 214.' }], { qrCode: 'SS-LOC-L2-214' });
  await turn(db, A, 'Door checklist on D214A.', [{ call: [['find_asset', { query: 'D214A' }]] }, { call: [['start_checklist', { checklist: 'commissioning' }]] }, { say: 'Step 1.' }]);
  await turn(db, A, 'Installed.', [{ call: [['answer_checklist_step', { result: 'pass' }]] }, { say: 'Step 2.' }]);
  let r = await turn(db, A, 'About three seconds.', [{ call: [['answer_checklist_step', { reading: 3 }]] }, { say: 'Take a photo.' }]);
  const draftId = r.state.recordId!;
  assert.equal(r.state.checklistPhotoFor, draftId);

  // The next turn tells the model a photo is awaited.
  const ph = await photo(db);
  r = await turn(db, A, "Here's the photo.", [
    { call: [['answer_checklist_step', { result: 'fail', reading: 3, note: 'Photo of the door closer sent.' }]] }, { say: 'Added. Step 3: does the latch catch?' },
  ], { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.match(r.seen[0].system, /Waiting for the photo of the failed step/);
  const out = toolOut(r.seen, 1) as { photoAdded: string; next: { step: number } };
  assert.ok(out.photoAdded);
  assert.equal(out.next.step, 3);
  assert.equal(r.state.checklistPhotoFor, undefined);
  const rec = await getRecord(as(db, A), { recordId: draftId });
  assert.deepEqual((rec.evidence as Array<{ id: string }>).map((e) => e.id), [ph]);
  const [{ n }] = await db.query<{ n: number }>('select count(*)::int as n from records');
  assert.equal(n, 1);

  r = await turn(db, A, 'Latch is good.', [{ call: [['answer_checklist_step', { result: 'pass' }]] }, { say: 'Step 4.' }]);
  assert.doesNotMatch(r.seen[0].system, /Waiting for the photo/);
  assert.deepEqual((toolOut(r.seen, 1) as { saved: { step: number; result: string } }).saved, { step: 3, result: 'pass' });
});

test('a contractor says the repair is done: photo, read-back, yes in the next turn; never the same turn, never someone else', async () => {
  const db = await createTestDb();
  const C = IDS.contractor;
  // A deficiency on D214A, approved and assigned to the door contractor.
  const draft = await createDraft(as(db, IDS.workerA), { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a,
    description: 'Closer is missing', origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db)] });
  const id = (draft.record as { id: string }).id;
  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'approve', ownerId: C, instruction: 'Install the closer', dueDate: '2026-12-10' });

  await turn(db, C, '', [{ say: 'Room 214.' }], { qrCode: 'SS-LOC-L2-214' });
  // No photo yet: it asks for one.
  let r = await turn(db, C, 'The closer is installed.', [{ call: [['submit_repair', {}]] }, { say: 'Take a photo of the finished repair.' }]);
  assert.equal(r.toolCalls[0].code, 'MISSING_FIELDS');

  // Photo: it reads back; a yes in the same turn is refused.
  const ph = await photo(db, C);
  r = await turn(db, C, 'Here.', [{ call: [['submit_repair', {}]] }, { call: [['submit_repair', { confirmed: true }]] }, { say: 'Mark the repair on D214A as done?' }],
    { attachments: [{ evidenceId: ph, kind: 'photo' }] });
  assert.equal((toolOut(r.seen, 1) as { askFirst: string }).askFirst, 'Mark the repair on D214A as done, with this photo?');
  assert.equal(r.toolCalls[1].ok, false);
  assert.equal((await getRecord(as(db, C), { recordId: id }) as { record: { work_status: string } }).record.work_status, 'open');
  assert.deepEqual(r.state.evidenceIds ?? [], [], 'the repair photo does not start a new draft');

  // The yes comes next turn. If the model forgets confirmed (as Haiku did), the tool tells it, and it retries.
  r = await turn(db, C, 'Yes.', [{ call: [['submit_repair', {}]] }, { call: [['submit_repair', { confirmed: true }]] }, { say: 'Sent to the supervisor.' }]);
  assert.match(String(toolOut(r.seen, 1).detail), /already read back.*confirmed: true/);
  r = { ...r, toolCalls: r.toolCalls.slice(1) };
  assert.match(r.seen[0].system, /Waiting for the worker's yes or no: mark the repair on D214A as done/);
  assert.equal(r.toolCalls[0].ok, true);
  const rec = await getRecord(as(db, IDS.supervisor), { recordId: id }) as unknown as { record: { work_status: string }; evidence: Array<{ id: string; purpose: string }> };
  assert.equal(rec.record.work_status, 'ready_for_verification');
  assert.equal(rec.evidence.find((e) => e.id === ph)?.purpose, 'repair');
  const [h] = await db.query<{ actor_type: string }>(`select actor_type from history where record_id = $1 and event = 'decision:submit_repair'`, [id]);
  assert.equal(h.actor_type, 'ai');

  // A read-back that gets no answer is dropped after one turn.
  const id2 = (await createDraft(as(db, IDS.workerA), { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214b,
    description: 'Hinge loose', origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db)] })).record as { id: string };
  await transitionRecord(as(db, IDS.supervisor), { recordId: id2.id, event: 'approve', ownerId: C, instruction: 'Tighten', dueDate: '2026-12-10' });
  r = await turn(db, C, 'D214B is fixed.', [{ call: [['find_asset', { query: 'D214B' }]] }, { call: [['submit_repair', {}]] }, { say: 'Mark it done?' }],
    { attachments: [{ evidenceId: await photo(db, C), kind: 'photo' }] });
  assert.ok(r.state.pendingRepair);
  r = await turn(db, C, 'What time is it?', [{ say: 'Noon.' }]);
  assert.equal(r.state.pendingRepair, undefined);
  r = await turn(db, C, 'Yes.', [{ call: [['submit_repair', { confirmed: true }]] }, { say: '...' }]);
  assert.equal(r.toolCalls[0].ok, false);

  // A worker with no repair assigned cannot submit one.
  await turn(db, IDS.workerB, '', [{ say: 'Room 214.' }], { qrCode: 'SS-LOC-L2-214' });
  r = await turn(db, IDS.workerB, 'D214B is fixed.', [{ call: [['submit_repair', { recordId: id2.id }]] }, { say: 'Only the assignee.' }],
    { attachments: [{ evidenceId: await photo(db, IDS.workerB), kind: 'photo' }] });
  assert.equal(r.toolCalls[0].code, 'NOT_ALLOWED');
});
