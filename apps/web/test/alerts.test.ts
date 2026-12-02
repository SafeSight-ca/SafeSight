/** Alerts: who hears about what, urgent hazards, reading them, and the emails. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { createEvidence } from '../lib/services/evidence';
import { createDraft, transitionRecord, updateRecord } from '../lib/services/records';
import { listAlerts, markAlertsRead, openAlert, sendPendingAlertEmails, setAlertEmails } from '../lib/services/alerts';
import { setMailerForTests, type Email } from '../lib/mail';
import { checkWorkflow } from '@safesight/tools/config-check';
import type { Db } from '../lib/db';

const P = IDS.project;
const photo = async (db: Db, user: string) =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.jpg`, contentType: 'image/jpeg' })).evidence.id as string;
const kinds = async (db: Db, user: string) => (await listAlerts(as(db, user))).alerts.map((a) => a.kind).sort();

test('deficiency: the contractor hears about the job, the supervisor about the repair, both about the close', async () => {
  const db = await createTestDb();
  const { record } = await createDraft(as(db, IDS.workerA), {
    clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a, description: 'Closer missing',
    origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db, IDS.workerA)],
  });
  const id = (record as { id: string }).id;
  assert.deepEqual(await kinds(db, IDS.supervisor), [], 'a normal new report waits in the review queue, no alert');

  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'approve', ownerId: IDS.contractor, dueDate: '2030-01-10', instruction: 'Fit a new closer' });
  const job = (await listAlerts(as(db, IDS.contractor))).alerts;
  assert.equal(job.length, 1);
  assert.equal(job[0].kind, 'new_job');
  assert.equal(job[0].title, 'New job: Closer missing');
  assert.match(job[0].body ?? '', /Room 214 · D214A\. Due Jan 10, 2030\. Fit a new closer/);
  assert.deepEqual(await kinds(db, IDS.supervisor), [], 'nobody is alerted about their own action');

  // The contractor says it is done (through Safi): the supervisor must check it.
  await transitionRecord(as(db, IDS.contractor, 'ai'), { recordId: id, event: 'submit_repair', evidenceId: await photo(db, IDS.contractor) });
  const check = (await listAlerts(as(db, IDS.supervisor))).alerts;
  assert.deepEqual(check.map((a) => [a.kind, a.title]), [['to_check', 'To check: Closer missing']]);
  assert.match(check[0].body ?? '', /^Ready for verification\. Door contractor · /);

  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'request_rework', reason: 'Closer is loose' });
  assert.deepEqual(await kinds(db, IDS.contractor), ['new_job', 'sent_back']);
  await transitionRecord(as(db, IDS.contractor), { recordId: id, event: 'submit_repair', evidenceId: await photo(db, IDS.contractor) });
  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'accept_repair' });
  assert.deepEqual(await kinds(db, IDS.contractor), ['closed', 'new_job', 'sent_back']);
  assert.deepEqual(await kinds(db, IDS.workerA), ['closed'], 'the worker who reported it hears it was closed');
  assert.deepEqual(await kinds(db, IDS.workerB), []);
});

test('a photo request goes to the person asked', async () => {
  const db = await createTestDb();
  const { record } = await createDraft(as(db, IDS.workerA), {
    clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a, description: 'Hinge bent',
    origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db, IDS.workerA)],
  });
  await transitionRecord(as(db, IDS.supervisor), { recordId: (record as { id: string }).id, event: 'request_evidence', instruction: 'Close-up of the top hinge' });
  const [a] = (await listAlerts(as(db, IDS.workerA))).alerts;
  assert.equal(a.kind, 'photo_request');
  assert.match(a.body ?? '', /Close-up of the top hinge/);
});

test('a high-risk hazard alerts every supervisor at once, only once', async () => {
  const db = await createTestDb();
  const { record } = await createDraft(as(db, IDS.workerA, 'ai'), {
    clientId: cid(), projectId: P, type: 'safety_observation', locationId: IDS.room216, description: 'Open edge at the stair, no guardrail',
    origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db, IDS.workerA)], fields: { hazard_type: 'fall' },
  });
  const id = (record as { id: string }).id;
  assert.deepEqual(await kinds(db, IDS.supervisor), [], 'risk not known yet');
  await updateRecord(as(db, IDS.workerA, 'ai'), { recordId: id, fields: { risk_level: 'high' } });
  await updateRecord(as(db, IDS.workerA), { recordId: id, description: 'Open edge at the main stair, no guardrail' });
  const { alerts, unread } = await listAlerts(as(db, IDS.supervisor));
  assert.equal(unread, 1);
  assert.equal(alerts[0].kind, 'urgent');
  assert.equal(alerts[0].urgent, true);
  assert.match(alerts[0].body ?? '', /^Hazard type: Fall from height, Risk level: High · .*Room 216 · Reported by Worker A$/);

  // Low risk: no urgent alert.
  const low = await createDraft(as(db, IDS.workerB), {
    clientId: cid(), projectId: P, type: 'safety_observation', locationId: IDS.room216, description: 'Cords across the floor',
    origin: 'crew_identified', locationSource: 'qr_scanned', fields: { hazard_type: 'slip_trip', risk_level: 'low' },
  });
  assert.ok(low.created);
  assert.equal((await listAlerts(as(db, IDS.supervisor))).unread, 1);
});

test('reading alerts: open one, mark all, nobody sees anyone else\'s', async () => {
  const db = await createTestDb();
  for (const d of ['One', 'Two']) {
    await createDraft(as(db, IDS.workerA), {
      clientId: cid(), projectId: P, type: 'safety_observation', locationId: IDS.room216, description: d,
      origin: 'crew_identified', locationSource: 'qr_scanned', fields: { hazard_type: 'fire', risk_level: 'high' },
    });
  }
  const sup = as(db, IDS.supervisor);
  const { alerts } = await listAlerts(sup);
  assert.equal(alerts.length, 2);
  await assert.rejects(openAlert(as(db, IDS.workerB), { alertId: alerts[0].id }), /not found/);
  const opened = await openAlert(sup, { alertId: alerts[0].id });
  assert.equal(opened.project_id, P);
  assert.equal((await listAlerts(sup)).unread, 1);
  assert.equal((await markAlertsRead(sup)).marked, 1);
  assert.equal((await listAlerts(sup, { unreadOnly: true })).alerts.length, 0);
});

test('emails: sent to people with an address and emails on; in-app-only kinds are not emailed', async () => {
  const db = await createTestDb();
  await db.query(`update profiles set email = 'sup@example.com' where id = $1`, [IDS.supervisor]);
  await db.query(`update profiles set email = 'door@example.com' where id = $1`, [IDS.contractor]);
  const { record } = await createDraft(as(db, IDS.workerA), {
    clientId: cid(), projectId: P, type: 'safety_observation', locationId: IDS.room216, description: 'Live wires exposed',
    origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db, IDS.workerA)], fields: { hazard_type: 'electrical', risk_level: 'high' },
  });
  await setAlertEmails(as(db, IDS.contractor), { on: false });
  await transitionRecord(as(db, IDS.supervisor), { recordId: (record as { id: string }).id, event: 'assign_action', ownerId: IDS.contractor, dueDate: '2030-01-01', instruction: 'Make it safe' });

  const sent: Email[] = [];
  setMailerForTests({ name: 'test', send: async (e) => { sent.push(e); } });
  try {
    assert.deepEqual(await sendPendingAlertEmails(db), { sent: 1, failed: 0, skipped: 1 });
    assert.deepEqual(await sendPendingAlertEmails(db), { sent: 0, failed: 0, skipped: 0 }, 'never twice');
  } finally { setMailerForTests(undefined); }
  assert.equal(sent[0].to, 'sup@example.com');
  assert.match(sent[0].subject, /^⚠ Urgent: Live wires exposed · /);
  assert.match(sent[0].text, /https:\/\/app\.safesight\.ca\/records\//);
});

test('workflow check: urgent_when must use a defined field and its options', () => {
  const base = {
    workflow: 'x', version: 1, title: 'X', required_fields: [], review: { on_submit: 'queue' },
    fields: { risk: { label: 'Risk', type: 'choice', options: ['low', 'high'] } },
    statuses: { draft: { label: 'Draft', phase: 'initial' }, done: { label: 'Done', phase: 'terminal' } },
    transitions: [{ event: 'close', from: ['draft'], to: 'done', roles: ['reviewer'], agent_allowed: false }],
  };
  assert.deepEqual(checkWorkflow({ ...base, urgent_when: { field: 'risk', values: ['high'] } }), []);
  assert.match(checkWorkflow({ ...base, urgent_when: { field: 'risk', values: ['extreme'] } })[0], /not an option/);
  assert.match(checkWorkflow({ ...base, urgent_when: { field: 'colour', values: ['red'] } })[0], /not defined/);
});
