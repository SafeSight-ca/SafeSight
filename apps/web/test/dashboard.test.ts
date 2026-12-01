/** Phase 3: the data behind the dashboard views. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { createEvidence } from '../lib/services/evidence';
import { createDraft, getRecord, listRecords, transitionRecord } from '../lib/services/records';
import { listActions, listMembers, openCounts, shiftSummary } from '../lib/services/dashboard';

const P = IDS.project;

async function draft(db: Awaited<ReturnType<typeof createTestDb>>, assetId = IDS.d214a, room = IDS.room214) {
  const A = as(db, IDS.workerA);
  const photo = await createEvidence(A, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/d/${cid()}.jpg`, locationId: room, assetId });
  return (await createDraft(A, { clientId: cid(), projectId: P, type: 'deficiency', locationId: room, assetId, description: 'Closer is missing', evidenceIds: [photo.evidence.id], origin: 'crew_identified', locationSource: 'voice_confirmed' })).record.id;
}

test('record page offers only the decisions this person may take, with what each needs', async () => {
  const db = await createTestDb();
  const id = await draft(db);
  const sup = await getRecord(as(db, IDS.supervisor), { recordId: id });
  assert.equal(sup.role, 'reviewer');
  assert.deepEqual(sup.availableTransitions.map((t) => t.event).sort(), ['approve', 'dismiss', 'request_evidence']);
  const approve = sup.availableTransitions.find((t) => t.event === 'approve')!;
  assert.deepEqual(approve.requires, ['owner_id', 'due_date']);
  assert.equal(approve.toLabel, 'Open');
  const worker = await getRecord(as(db, IDS.workerA), { recordId: id });
  assert.deepEqual(worker.availableTransitions, []);
});

test('queue rows carry a photo, a phase and whether a reviewer must decide', async () => {
  const db = await createTestDb();
  const id = await draft(db);
  const { records } = await listRecords(as(db, IDS.supervisor), { projectId: P, openOnly: true, withPhotos: true });
  const r = records.find((x) => x.id === id)!;
  assert.equal(r.phase, 'initial');
  assert.equal(r.needsDecision, true);
  assert.match(r.photoUrl ?? '', /^https:\/\/storage\.test\/download\//);
});

test('members, action tracker (overdue first) and open counts', async () => {
  const db = await createTestDb();
  const SUP = as(db, IDS.supervisor);
  const { members } = await listMembers(SUP, { projectId: P });
  assert.deepEqual(members.map((m) => m.role).sort(), ['assignee', 'reviewer', 'worker', 'worker']);

  const late = await draft(db);
  const later = await draft(db, IDS.d216a, IDS.room216);
  await transitionRecord(SUP, { recordId: later, event: 'approve', ownerId: IDS.contractor, dueDate: '2999-01-01', instruction: 'Adjust closer' });
  await transitionRecord(SUP, { recordId: late, event: 'approve', ownerId: IDS.contractor, dueDate: '2000-01-01', instruction: 'Install closer' });

  const all = await listActions(SUP, { projectId: P });
  assert.deepEqual(all.actions.map((a) => [a.instruction, a.overdue]), [['Install closer', true], ['Adjust closer', false]]);
  assert.equal(all.actions[0].owner_name, 'Door contractor');
  assert.equal(all.actions[0].location_path, 'Building A / Level 2 / Room 214');
  assert.equal((await listActions(as(db, IDS.workerA), { projectId: P })).actions.length, 0, 'workers only see their own actions');
  assert.equal((await listActions(as(db, IDS.contractor), { projectId: P })).actions.length, 2);

  const counts = await openCounts(SUP, { projectId: P });
  assert.equal(counts.byLocation[IDS.room214], 1);
  assert.equal(counts.byAsset[IDS.d216a], 1);
});

test('shift summary groups recent History by record, with names and the AI marked', async () => {
  const db = await createTestDb();
  const SUP = as(db, IDS.supervisor);
  const id = await draft(db);
  await transitionRecord(SUP, { recordId: id, event: 'request_evidence', instruction: 'Close-up of door head' });
  const s = await shiftSummary(SUP, { projectId: P, sinceHours: 12 });
  assert.equal(s.records.length, 1);
  const g = s.records[0];
  assert.equal(g.asset_tag, 'D214A');
  assert.equal(g.status_label, 'Needs evidence');
  const names = new Set(g.events.map((e) => e.by_name));
  assert.ok(names.has('Worker A') && names.has('Supervisor'));
  assert.equal(g.events[0].event, 'status_changed', 'latest first');
  // Assignees only see records they have work on.
  assert.equal((await shiftSummary(as(db, IDS.contractor), { projectId: P })).records.length, 0);
});
