/** PDF reports for a record and a checklist. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { extractText, getDocumentProxy } from 'unpdf';
import { cid, createTestDb, fakeStorage, IDS } from './helpers';
import type { Ctx } from '../lib/context';
import type { Db } from '../lib/db';
import type { FileStorage } from '../lib/storage';
import { createEvidence } from '../lib/services/evidence';
import { createDraft, transitionRecord } from '../lib/services/records';
import { answerStep, startChecklist } from '../lib/services/checklists';
import { checklistReport, recordReport } from '../lib/services/reports';

const P = IDS.project;
const JPEG = readFileSync(join(import.meta.dirname, 'fixtures', 'door.jpg'));
const storage: FileStorage = { ...fakeStorage, download: async (path) => ({ data: (path.endsWith('.jpg') ? new Uint8Array(JPEG) : new Uint8Array([1, 2, 3])).buffer as ArrayBuffer, contentType: 'image/jpeg' }) };
const as = (db: Db, userId: string): Ctx => ({ db, userId, actorType: 'user', storage });
const photo = async (db: Db, user: string, ext = 'jpg') =>
  (await createEvidence(as(db, user), { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/x/${cid()}.${ext}`, contentType: 'image/jpeg' })).evidence.id as string;

async function text(bytes: Uint8Array) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  return (await extractText(pdf, { mergePages: true })).text as string;
}

test('record report: summary, photos, work and every history entry, in the reader’s time zone', async () => {
  const db = await createTestDb();
  const draft = await createDraft(as(db, IDS.workerA), { clientId: cid(), projectId: P, type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a,
    description: 'Closer is missing → arm not installed', origin: 'crew_identified', locationSource: 'qr_scanned', evidenceIds: [await photo(db, IDS.workerA), await photo(db, IDS.workerA, 'heic')] });
  const id = (draft.record as { id: string }).id;
  await transitionRecord(as(db, IDS.supervisor), { recordId: id, event: 'approve', ownerId: IDS.contractor, instruction: 'Install the closer per Rev C', dueDate: '2026-12-10' });
  await transitionRecord(as(db, IDS.contractor), { recordId: id, event: 'submit_repair', evidenceId: await photo(db, IDS.contractor) });

  const file = await recordReport(as(db, IDS.supervisor), { recordId: id, timeZone: 'America/Edmonton' });
  assert.match(file.filename, /^safesight-d214a-closer-is-missing.*\.pdf$/);
  const doc = await PDFDocument.load(file.bytes);
  assert.ok(doc.getPageCount() >= 1);
  const t = await text(file.bytes);
  if (process.env.REPORT_OUT) (await import('node:fs')).writeFileSync(`${process.env.REPORT_OUT}/record.pdf`, file.bytes);
  for (const s of ['D214A: Closer is missing -> arm not installed', 'Ready for verification', 'Building A / Level 2 / Room 214', 'Install the closer per Rev C',
    'Door contractor', 'Dec 10, 2026', 'Decision: approve and', 'Decision: submit repair', 'PHOTOS (3)', 'Photo format not shown in PDF', 'America/Edmonton', 'Page 1 of']) {
    assert.ok(t.includes(s), `report lacks "${s}"`);
  }
  // Same access as the page: a worker who has nothing to do with it cannot download it.
  await assert.rejects(recordReport(as(db, IDS.stranger), { recordId: id, timeZone: 'UTC' }), /not a member/);
});

test('checklist report: every step with its result, the failed steps’ records and photos', async () => {
  const db = await createTestDb();
  const A = IDS.workerA;
  const { run } = await startChecklist(as(db, A), { projectId: P, assetId: IDS.d214a, checklist: 'commissioning' });
  await answerStep(as(db, A), { runId: run.id, result: 'pass' });
  await answerStep(as(db, A), { runId: run.id, value: 3 });
  await answerStep(as(db, A), { runId: run.id, result: 'fail', note: 'Strike plate is misaligned', evidenceId: await photo(db, A) });
  const file = await checklistReport(as(db, IDS.supervisor), { runId: run.id, timeZone: 'America/Edmonton' });
  assert.equal(file.filename, 'safesight-door-commissioning-d214a.pdf');
  const t = await text(file.bytes);
  if (process.env.REPORT_OUT) (await import('node:fs')).writeFileSync(`${process.env.REPORT_OUT}/checklist.pdf`, file.bytes);
  for (const s of ['Door commissioning: D214A', 'In progress: 3 of 6 steps', '1 passed, 2 failed', 'Fail: 3 s', 'min 5 s', 'Strike plate is misaligned',
    'RECORDS MADE FROM FAILED STEPS', 'Not answered', 'Step 3: Latch engages']) {
    assert.ok(t.includes(s), `report lacks "${s}"`);
  }
});
