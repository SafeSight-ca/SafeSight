/** Phase 9: changing checklists and workflows in the dashboard makes new versions. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { getChecklistDefinition, getWorkflowDefinition, listDefinitions, saveChecklist, saveWorkflow } from '../lib/services/definitions';
import { answerStep, getRun, startChecklist } from '../lib/services/checklists';
import { createDraft, getRecord } from '../lib/services/records';
import { createEvidence } from '../lib/services/evidence';

const P = IDS.project;

test('a checklist change is a new version; a run already started keeps its steps; workers cannot change it', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  const before = await startChecklist(as(db, IDS.workerA), { projectId: P, assetId: IDS.d214a, checklist: 'commissioning' });

  const { row } = await getChecklistDefinition(S, { projectId: P, name: 'door_commissioning' });
  const def = structuredClone(row!.definition);
  def.steps.splice(5, 0, { id: 'stop', text: 'Door stop fitted', ask: 'Is the door stop fitted?', answer: 'pass_fail', photo: 'on_fail', on_fail: { create: 'deficiency' } });

  await assert.rejects(saveChecklist(as(db, IDS.workerA), { projectId: P, definition: def }), /only a reviewer or admin/);
  const bad = structuredClone(def);
  bad.steps[1] = { ...bad.steps[1], min: undefined };
  await assert.rejects(saveChecklist(S, { projectId: P, definition: bad }), (e: { details?: { problems?: string[] } }) =>
    !!e.details?.problems?.some((p) => /reading step "closing_time" needs min or max/.test(p)));
  const unknownType = structuredClone(def);
  unknownType.steps[0].on_fail = { create: 'snag', fields: {} };
  await assert.rejects(saveChecklist(S, { projectId: P, definition: unknownType }), /creates unknown record type "snag"/);

  const saved = await saveChecklist(S, { projectId: P, definition: { ...def, version: 99 }, note: 'Added the door stop' });
  assert.deepEqual(saved, { name: 'door_commissioning', version: 2 }, 'the next number, whatever the JSON says');

  // The open run keeps version 1 (6 steps). A new run on another door uses version 2 (7 steps).
  assert.equal((await getRun(as(db, IDS.workerA), { runId: before.run.id })).steps.length, 6);
  const after = await startChecklist(as(db, IDS.workerA), { projectId: P, assetId: IDS.d214b, checklist: 'commissioning' });
  assert.equal(after.run.steps.length, 7);
  assert.equal(after.run.steps[5].id, 'stop');

  const list = await listDefinitions(S, { projectId: P });
  const dc = list.checklists.find((c) => c.name === 'door_commissioning')!;
  assert.deepEqual(dc.versions.map((v) => [v.version, v.by, v.note]), [[2, 'Supervisor', 'Added the door stop'], [1, null, null]]);
  assert.equal(list.canEdit, true);
  assert.equal((await listDefinitions(as(db, IDS.workerA), { projectId: P })).canEdit, false);

  // A brand-new checklist for a room.
  const fresh = await saveChecklist(S, { projectId: P, definition: {
    checklist: 'end_of_day', version: 1, title: 'End of day', scope: 'location',
    steps: [{ id: 'tools_away', text: 'Tools put away', ask: 'Are the tools put away?', answer: 'pass_fail' }],
  } });
  assert.deepEqual(fresh, { name: 'end_of_day', version: 1 });
  const { run } = await startChecklist(as(db, IDS.workerA), { projectId: P, locationId: IDS.room214, checklist: 'end of day' });
  const done = await answerStep(as(db, IDS.workerA), { runId: run.id, result: 'pass' });
  assert.equal(done.run.status, 'completed');
});

test('a workflow change is a new version for new records; the assistant can never be allowed a reviewer decision', async () => {
  const db = await createTestDb();
  const S = as(db, IDS.supervisor);
  const { row } = await getWorkflowDefinition(S, { projectId: P, name: 'deficiency' });
  const old = await createDraft(as(db, IDS.workerA), { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a,
    description: 'Old one', origin: 'crew_identified', locationSource: 'qr_scanned' });

  const approve = structuredClone(row!.definition);
  approve.transitions.find((t) => t.event === 'approve')!.agent_allowed = true;
  await assert.rejects(saveWorkflow(S, { projectId: P, definition: JSON.stringify(approve) }), /approve" is for reviewers only, so agent_allowed must be false/);
  await assert.rejects(saveWorkflow(S, { projectId: P, definition: '{ not json' }), /not valid JSON/);

  const renamed = structuredClone(row!.definition);
  renamed.statuses.open.label = 'Assigned';
  const saved = await saveWorkflow(S, { projectId: P, definition: JSON.stringify(renamed), note: 'Clearer label' });
  assert.equal(saved.version, row!.version + 1);

  const photo = (await createEvidence(as(db, IDS.workerA), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/a.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
  const fresh = await createDraft(as(db, IDS.workerA), { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214b,
    description: 'New one', origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [photo] });
  const labelOf = async (id: string) => (await getRecord(S, { recordId: id })).statusLabels.open;
  assert.equal(await labelOf((fresh.record as { id: string }).id), 'Assigned');
  assert.equal(await labelOf((old.record as { id: string }).id), 'Open');
  assert.equal((await getWorkflowDefinition(S, { projectId: P, name: 'deficiency' })).recordsUsingIt, 2);
});
