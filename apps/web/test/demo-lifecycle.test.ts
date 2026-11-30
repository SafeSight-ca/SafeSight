/**
 * Phase 1 acceptance test: the door D214A demo, run through the service layer
 * with real roles. A record with a photo is created, linked to room and door,
 * moved through the deficiency lifecycle by role, and every change is in History.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { findAssets, findLocations } from '../lib/services/places';
import { createEvidence, linkEvidence, setTranscript, unlinkEvidence } from '../lib/services/evidence';
import { createDraft, findOpenItems, getRecord, listRecords, relinkRecord, submitForReview, transitionRecord, updateRecord } from '../lib/services/records';
import { getMyTasks } from '../lib/services/tasks';
import { searchDocuments } from '../lib/services/documents';
import { AppError } from '../lib/errors';

const rejects = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof AppError && e.code === code);

test('door D214A: two people, two visits, full lifecycle', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), B = as(db, IDS.workerB), SUP = as(db, IDS.supervisor), DOOR = as(db, IDS.contractor);
  const P = IDS.project;

  // 1. "I'm on Level 2, Room 214" -> one room, not the level.
  const loc = await findLocations(A, { projectId: P, query: "I'm on Level 2, Room 214" });
  assert.equal(loc.matches.length, 1);
  assert.equal(loc.matches[0].id, IDS.room214);
  assert.equal(loc.matches[0].path, 'Building A / Level 2 / Room 214');
  // A QR scan finds the same room.
  assert.equal((await findLocations(A, { projectId: P, query: 'SS-LOC-L2-214' })).matches[0].id, IDS.room214);

  // 2. "Work on door D214A", then the closer question, answered from Rev C only.
  const asset = await findAssets(A, { projectId: P, query: 'door D214A', locationId: IDS.room214 });
  assert.deepEqual(asset.matches.map((m) => m.tag), ['D214A']);
  const docs = await searchDocuments(A, { projectId: P, question: 'Which closer is specified here?', assetId: IDS.d214a, locationId: IDS.room214 });
  assert.ok(docs.passages.length > 0);
  assert.equal(docs.passages[0].revision, 'Rev C');
  assert.match(docs.passages[0].content, /D214A.*Grade 1/);
  assert.ok(docs.passages.every((p) => p.revision === 'Rev C'), 'superseded Rev B must never be returned');

  // 3. "Capture this. The closer is missing." Photo first, then the draft.
  const photo = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/2026/11/a.jpg`, contentType: 'image/jpeg', locationId: IDS.room214, assetId: IDS.d214a });
  const voice = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'voice_note', fileRef: `${P}/2026/11/a.m4a`, locationId: IDS.room214 });
  await setTranscript(A, { evidenceId: voice.evidence.id, transcript: 'capture this, the closer is missing', model: 'whisper-1' });
  const draft = await createDraft(A, {
    clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a,
    description: 'Closer is missing', evidenceIds: [photo.evidence.id, voice.evidence.id], origin: 'crew_identified', locationSource: 'voice_confirmed',
  });
  const id = draft.record.id;
  assert.equal(draft.record.work_status, 'draft');
  assert.deepEqual(draft.missingFields, []);
  await submitForReview(A, { recordId: id });

  // The worker cannot approve their own draft, and the AI can never approve.
  await rejects(transitionRecord(A, { recordId: id, event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15' }), 'NOT_ALLOWED');
  await rejects(transitionRecord(as(db, IDS.supervisor, 'ai'), { recordId: id, event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15' }), 'NOT_ALLOWED');

  // 4. The supervisor sees it in the queue and approves it, assigned to the door contractor.
  const queue = await listRecords(SUP, { projectId: P, openOnly: true });
  const row = queue.records.find((r) => r.id === id)!;
  assert.equal(row.needsDecision, true);
  assert.equal(row.asset_tag, 'D214A');
  await rejects(transitionRecord(SUP, { recordId: id, event: 'approve', ownerId: IDS.contractor }), 'INVALID'); // no due date
  const approved = await transitionRecord(SUP, { recordId: id, event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15', instruction: 'Install the specified closer' });
  assert.equal(approved.record.work_status, 'open');

  // The contractor sees the task in Room 214.
  const tasks = await getMyTasks(DOOR, { projectId: P, locationId: IDS.room214 });
  assert.equal(tasks.actions.length, 1);
  assert.equal(tasks.actions[0].instruction, 'Install the specified closer');

  // 5. The contractor cannot submit without a repair photo, then submits one.
  await rejects(transitionRecord(DOOR, { recordId: id, event: 'submit_repair' }), 'INVALID');
  await rejects(transitionRecord(B, { recordId: id, event: 'submit_repair' }), 'NOT_ALLOWED'); // worker B owns no action
  const repair = await createEvidence(DOOR, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/2026/12/r.jpg`, locationId: IDS.room214, assetId: IDS.d214a });
  const submitted = await transitionRecord(DOOR, { recordId: id, event: 'submit_repair', evidenceId: repair.evidence.id });
  assert.equal(submitted.record.work_status, 'ready_for_verification');

  // 6. Worker B, next visit: "What is still open here?" returns it with the original photo.
  const open = await findOpenItems(B, { projectId: P, locationId: IDS.room214 });
  assert.equal(open.records.length, 1);
  assert.equal(open.records[0].asset_tag, 'D214A');
  assert.equal(open.records[0].original_photo_ref, `${P}/2026/11/a.jpg`);
  assert.match(open.records[0].original_photo_url, /^https:\/\/storage\.test\/download\//);

  // 7. Rework once, then the repair is accepted with before and after photos.
  await transitionRecord(SUP, { recordId: id, event: 'request_rework', reason: 'Arm not adjusted' });
  assert.equal((await getMyTasks(DOOR, { projectId: P })).actions.length, 1, 'the action reopens');
  await transitionRecord(DOOR, { recordId: id, event: 'submit_repair' }); // repair photo already linked
  const closed = await transitionRecord(SUP, { recordId: id, event: 'accept_repair' });
  assert.equal(closed.record.work_status, 'closed');
  assert.equal((await findOpenItems(B, { projectId: P, locationId: IDS.room214 })).records.length, 0);

  // Closed records take no new evidence until they are reopened.
  const late = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/2026/12/late.jpg` });
  await rejects(linkEvidence(A, { recordId: id, evidenceId: late.evidence.id, purpose: 'supporting' }), 'CONFLICT');

  // History holds the whole story, with who did what.
  const full = await getRecord(SUP, { recordId: id });
  const events = full.history.map((h) => h.event);
  for (const e of ['record_created', 'evidence_linked', 'submitted_for_review', 'decision:approve', 'action_assigned',
                   'decision:submit_repair', 'action_completed', 'decision:request_rework', 'action_open', 'decision:accept_repair']) {
    assert.ok(events.includes(e), `history is missing ${e}`);
  }
  const statusChanges = full.history.filter((h) => h.event === 'status_changed').map((h) => `${h.details.from}>${h.details.to}`);
  assert.deepEqual(statusChanges, ['draft>open', 'open>ready_for_verification', 'ready_for_verification>open', 'open>ready_for_verification', 'ready_for_verification>closed']);
  const approve = full.history.find((h) => h.event === 'decision:approve')!;
  assert.equal(approve.by_user, IDS.supervisor);
  assert.equal(approve.details.owner_id, IDS.contractor);
  assert.equal(full.evidence.find((e) => e.purpose === 'repair')?.url, `https://storage.test/download/${P}/2026/12/r.jpg`);
  assert.deepEqual(full.availableEvents, ['reopen']);
});

test('reviewer asks for a clearer photo; the worker answers on the same record', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), SUP = as(db, IDS.supervisor), P = IDS.project;
  const photo = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/1.jpg` });
  const { record } = await createDraft(A, { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a, description: 'Closer missing', evidenceIds: [photo.evidence.id], origin: 'crew_identified', locationSource: 'qr_scanned' });

  await rejects(transitionRecord(SUP, { recordId: record.id, event: 'request_evidence' }), 'INVALID'); // instruction required
  await transitionRecord(SUP, { recordId: record.id, event: 'request_evidence', instruction: 'Close-up of door head' });
  const tasks = await getMyTasks(A, { projectId: P, locationId: IDS.room214 });
  assert.equal(tasks.evidenceRequests[0].instruction, 'Close-up of door head');

  // Worker B was not asked, so cannot answer it.
  const other = await createEvidence(as(db, IDS.workerB), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/b.jpg` });
  await rejects(transitionRecord(as(db, IDS.workerB), { recordId: record.id, event: 'evidence_added', evidenceId: other.evidence.id }), 'NOT_ALLOWED');

  // The agent may attach the requested photo for the worker (agent_allowed), and it is marked as done by the AI.
  const close = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/2.jpg` });
  const res = await transitionRecord(as(db, IDS.workerA, 'ai'), { recordId: record.id, event: 'evidence_added', evidenceId: close.evidence.id });
  assert.equal(res.record.work_status, 'draft');
  const full = await getRecord(SUP, { recordId: record.id });
  assert.equal(full.requests[0].status, 'fulfilled');
  assert.equal(full.requests[0].fulfilled_evidence_id, close.evidence.id);
  assert.equal(full.evidence.find((e) => e.id === close.evidence.id)?.purpose, 'requested_view');
  assert.equal(full.history.find((h) => h.event === 'decision:evidence_added')?.actor_type, 'ai');
});

test('capture first, answer later; relinks keep the old link in History', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), SUP = as(db, IDS.supervisor), P = IDS.project;
  // No door yet: the draft is saved and the missing field is reported.
  const photo = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/y/1.jpg`, locationId: IDS.room214 });
  const d = await createDraft(A, { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, evidenceIds: [photo.evidence.id], origin: 'crew_identified', locationSource: 'voice_confirmed' });
  assert.deepEqual(d.missingFields, ['asset', 'description']);
  await rejects(submitForReview(A, { recordId: d.record.id }), 'INVALID');

  // "Two doors match": the spoken name is ambiguous.
  const two = await findAssets(A, { projectId: P, query: 'door 214', locationId: IDS.room214 });
  assert.deepEqual(two.matches.map((m) => m.tag), ['D214A', 'D214B']);
  // A tag from another room is flagged, and the worker cannot attach it.
  const other = await findAssets(A, { projectId: P, query: 'D216A', locationId: IDS.room214 });
  assert.equal(other.matches[0].in_location, false);
  await rejects(relinkRecord(A, { recordId: d.record.id, assetId: IDS.d216a }), 'CONFLICT');

  // The worker answers later.
  await relinkRecord(A, { recordId: d.record.id, assetId: IDS.d214a });
  const upd = await updateRecord(A, { recordId: d.record.id, description: 'Closer is missing' });
  assert.deepEqual(upd.missingFields, []);

  // The reviewer moves it to the door in Room 216: location follows, old values stay in History.
  await relinkRecord(SUP, { recordId: d.record.id, assetId: IDS.d216a });
  const full = await getRecord(SUP, { recordId: d.record.id });
  assert.equal(full.record.location_id, IDS.room216);
  assert.equal(full.record.location_source, 'reviewer_corrected');
  const relinks = full.history.filter((h) => h.event === 'asset_relinked').map((h) => [h.details.from, h.details.to]);
  assert.deepEqual(relinks, [[null, IDS.d214a], [IDS.d214a, IDS.d216a]]);
  assert.ok(full.history.some((h) => h.event === 'location_relinked' && h.details.from === IDS.room214));
  assert.ok(full.history.some((h) => h.event === 'fields_edited' && h.details.before.description === null));

  // Photo moved to the wrong record: unlink keeps the evidence and logs it.
  await rejects(unlinkEvidence(A, { recordId: d.record.id, evidenceId: photo.evidence.id }), 'NOT_ALLOWED');
  await unlinkEvidence(SUP, { recordId: d.record.id, evidenceId: photo.evidence.id });
  const after = await getRecord(SUP, { recordId: d.record.id });
  assert.ok(after.evidence[0].unlinked_at);
  assert.ok(after.history.some((h) => h.event === 'evidence_unlinked'));
});

test('duplicates, AI suggestions, offline retries and dismissal', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), SUP = as(db, IDS.supervisor), AI = as(db, IDS.workerA, 'ai'), P = IDS.project;

  // Offline retry with the same clientId returns the same item, not a copy.
  const evId = cid();
  const e1 = await createEvidence(A, { clientId: evId, projectId: P, kind: 'photo', fileRef: `${P}/z/1.jpg` });
  const e2 = await createEvidence(A, { clientId: evId, projectId: P, kind: 'photo', fileRef: `${P}/z/1.jpg` });
  assert.equal(e2.created, false);
  assert.equal(e2.evidence.id, e1.evidence.id);
  const recId = cid();
  const r1 = await createDraft(A, { clientId: recId, projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a, description: 'x', evidenceIds: [e1.evidence.id], origin: 'crew_identified', locationSource: 'qr_scanned', capturedAt: '2026-11-30T10:00:00Z' });
  const r2 = await createDraft(A, { clientId: recId, projectId: P, type: 'deficiency', locationId: IDS.room214, origin: 'crew_identified', locationSource: 'qr_scanned' });
  assert.equal(r2.created, false);
  assert.equal(r2.record.id, r1.record.id);
  // JSON columns hold objects, not quoted text (the production driver once stored them as strings).
  const withFields = await createDraft(A, { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room216, description: 'f', fields: { severity: 'high' }, origin: 'crew_identified', locationSource: 'qr_scanned' });
  assert.deepEqual(withFields.record.fields, { severity: 'high' });
  const meta = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'reading', reading: { value: 3, unit: 'N' }, metadata: { device: 'gen2' } });
  assert.deepEqual([meta.evidence.reading, meta.evidence.metadata], [{ value: 3, unit: 'N' }, { device: 'gen2' }]);
  const edited = await updateRecord(A, { recordId: withFields.record.id, fields: { note: 'x' } });
  assert.deepEqual(edited.record.fields, { severity: 'high', note: 'x' });
  // Captured earlier than it arrived: the reviewer can see the delay.
  const listed = (await listRecords(SUP, { projectId: P })).records.find((r) => r.id === r1.record.id)!;
  assert.ok(listed.delayedSeconds > 0);

  // Another issue on the same door: the caller is told about the open record.
  const second = await createDraft(AI, { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a, description: 'Possible gap at threshold', origin: 'ai_suggested_pending', locationSource: 'voice_confirmed' });
  assert.equal(second.existingOpen.length, 1);
  assert.equal(second.existingOpen[0].id, r1.record.id);
  // The AI cannot accept its own suggestion; a person can.
  await rejects(updateRecord(AI, { recordId: second.record.id, acceptAiSuggestion: true }), 'NOT_ALLOWED');
  const accepted = await updateRecord(A, { recordId: second.record.id, acceptAiSuggestion: true });
  assert.equal(accepted.record.origin, 'ai_suggested_crew_accepted');
  const hist = (await getRecord(SUP, { recordId: second.record.id })).history;
  assert.equal(hist.find((h) => h.event === 'record_created')?.actor_type, 'ai');
  assert.ok(hist.some((h) => h.event === 'origin_changed' && h.actor_type === 'user'));

  // Dismiss needs a reason, and keeps the record.
  await rejects(transitionRecord(SUP, { recordId: second.record.id, event: 'dismiss' }), 'INVALID');
  const dismissed = await transitionRecord(SUP, { recordId: second.record.id, event: 'dismiss', reason: 'Duplicate of the closer issue' });
  assert.equal(dismissed.record.work_status, 'dismissed');
  await rejects(transitionRecord(SUP, { recordId: second.record.id, event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-01' }), 'CONFLICT');
});

test('permissions: strangers, assignees, camera switch, files outside the project', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), DOOR = as(db, IDS.contractor), X = as(db, IDS.stranger), P = IDS.project;
  await rejects(findLocations(X, { projectId: P, query: 'Room 214' }), 'NOT_ALLOWED');
  await rejects(createEvidence(X, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/s.jpg` }), 'NOT_ALLOWED');
  await rejects(createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: 'other-project/s.jpg' }), 'INVALID');

  const { record } = await createDraft(A, { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, description: 'x', origin: 'crew_identified', locationSource: 'voice_confirmed' });
  // The contractor has no work on it yet, so cannot see it.
  await rejects(getRecord(DOOR, { recordId: record.id }), 'NOT_ALLOWED');
  assert.equal((await listRecords(DOOR, { projectId: P })).records.length, 0);
  await rejects(getRecord(X, { recordId: record.id }), 'NOT_ALLOWED');
  // Workers cannot edit other people's drafts.
  await rejects(updateRecord(as(db, IDS.workerB), { recordId: record.id, description: 'y' }), 'NOT_ALLOWED');

  // Admin switches the camera off for the project.
  await db.query(`update projects set settings = jsonb_set(settings, '{camera_enabled}', 'false') where id = $1`, [P]);
  await rejects(createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/c.jpg` }), 'NOT_ALLOWED');
  await createEvidence(A, { clientId: cid(), projectId: P, kind: 'voice_note', transcript: 'audio still works' });

  // No approved source: the search says so instead of guessing.
  const none = await searchDocuments(A, { projectId: P, question: 'What fire rating does the ceiling need?' });
  assert.equal(none.passages.length, 0);
});
