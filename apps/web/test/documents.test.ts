/** Real project documents: upload a PDF, read it into passages, new revisions replace old ones for search. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { as, createTestDb, IDS } from './helpers';
import type { FileStorage } from '../lib/storage';
import type { Ctx } from '../lib/context';
import { documentUploadUrl, ingestDocument, listDocuments, searchDocuments } from '../lib/services/documents';
import { chunkPages } from '../lib/documents/chunk';

const P = IDS.project;
const pdf = readFileSync(new URL('./fixtures/door-hardware-schedule-rev-d.pdf', import.meta.url));

/** Storage that holds what was "uploaded". */
function memoryStorage(files: Map<string, Buffer>): FileStorage {
  return {
    async createUploadUrl(path) { return { url: `memory://${path}` }; },
    async createDownloadUrl(path) { return `memory://${path}`; },
    async download(path) {
      const b = files.get(path);
      if (!b) throw new Error('missing');
      return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, contentType: 'application/octet-stream' };
    },
  };
}
const withStorage = (ctx: Ctx, files: Map<string, Buffer>): Ctx => ({ ...ctx, storage: memoryStorage(files) });

test('a reviewer uploads Rev D: it replaces Rev C for search, and passages are tied to their door', async () => {
  const db = await createTestDb();
  const files = new Map<string, Buffer>();
  const sup = withStorage(as(db, IDS.supervisor), files);

  const before = await searchDocuments(sup, { projectId: P, question: 'Which closer is specified?', assetId: IDS.d214a });
  assert.equal(before.passages[0].revision, 'Rev C');

  const { fileRef } = await documentUploadUrl(sup, { projectId: P, contentType: 'application/pdf' });
  assert.match(fileRef, new RegExp(`^${P}/documents/.+\\.pdf$`));
  files.set(fileRef, pdf);
  const out = await ingestDocument(sup, { projectId: P, fileRef, contentType: 'application/pdf', title: 'Door Hardware Schedule', revision: 'Rev D', docType: 'hardware_schedule' });
  assert.equal(out.pages, 2);
  assert.equal(out.replaced, 'Rev C');
  assert.ok(out.passages >= 4);

  // Search now answers from Rev D only, and only with the active door's passage.
  const after = await searchDocuments(sup, { projectId: P, question: 'Which closer is specified?', assetId: IDS.d214a });
  assert.ok(after.passages.length > 0);
  assert.ok(after.passages.every((p) => p.revision === 'Rev D'), 'never a superseded revision');
  assert.match(after.passages[0].content, /D214A/);
  assert.ok(!after.passages.some((p) => /D214B|D216A/.test(p.content)), 'other doors are not mixed in');

  // A fact only in Rev D is now found (it was "not found" before).
  const fire = await searchDocuments(sup, { projectId: P, question: 'What fire rating does this door need?', assetId: IDS.d216a });
  assert.match(fire.passages[0].content, /20 minutes/);

  const { documents, canUpload } = await listDocuments(sup, { projectId: P });
  assert.equal(canUpload, true);
  const sched = documents.filter((d) => d.title === 'Door Hardware Schedule');
  assert.deepEqual(sched.map((d) => [d.revision, d.status]), [['Rev D', 'current'], ['Rev C', 'superseded'], ['Rev B', 'superseded']]);
  assert.equal(sched[0].page_count, 2);
  assert.equal(sched[0].uploaded_by_name, 'Supervisor');
});

test('upload rules: reviewers only, same revision twice refused, unreadable files change nothing', async () => {
  const db = await createTestDb();
  const files = new Map<string, Buffer>();
  const worker = withStorage(as(db, IDS.workerA), files);
  const sup = withStorage(as(db, IDS.supervisor), files);

  await assert.rejects(documentUploadUrl(worker, { projectId: P, contentType: 'application/pdf' }), /only reviewers/);
  await assert.rejects(documentUploadUrl(sup, { projectId: P, contentType: 'image/png' }), /PDF or a text file/);
  assert.equal((await listDocuments(worker, { projectId: P })).canUpload, false);

  const { fileRef } = await documentUploadUrl(sup, { projectId: P, contentType: 'application/pdf' });
  files.set(fileRef, Buffer.from('this is not a pdf'));
  await assert.rejects(ingestDocument(sup, { projectId: P, fileRef, contentType: 'application/pdf', title: 'Door Hardware Schedule', revision: 'Rev D' }), /could not be read/);
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from documents where status = 'current' and revision = 'Rev C'`);
  assert.equal(n, 1, 'Rev C is still current');

  await assert.rejects(ingestDocument(sup, { projectId: P, fileRef: 'other-project/documents/x.pdf', contentType: 'application/pdf', title: 'X', revision: '1' }), /not a document of this project/);

  const { fileRef: ok } = await documentUploadUrl(sup, { projectId: P, contentType: 'text/plain' });
  files.set(ok, Buffer.from('Site rules\nHard hats in all areas.\nDoor D214B: keep closed at night.'));
  const r = await ingestDocument(sup, { projectId: P, fileRef: ok, contentType: 'text/plain', title: 'Site rules', revision: '1' });
  assert.equal(r.replaced, null);
  await assert.rejects(ingestDocument(sup, { projectId: P, fileRef: ok, contentType: 'text/plain', title: 'site rules', revision: '1' }), /already uploaded/);
});

test('chunking: one passage per door, headings start new passages, rooms tagged when only a room is named', () => {
  const chunks = chunkPages(
    ['Schedule\nRev 1\nDoor D1, Room 1. Closer A.\nHinges B.\nDoor D2, Room 1. Closer C.\nNotes\nRoom 2: paint the frames.'],
    [{ id: 'a1', tag: 'D1', location_id: 'r1' }, { id: 'a2', tag: 'D2', location_id: 'r1' }],
    [{ id: 'r1', name: 'Room 1' }, { id: 'r2', name: 'Room 2' }],
  );
  assert.deepEqual(chunks.map((c) => [c.assetId, c.locationId, c.content.split('\n')[0]]), [
    [null, null, 'Schedule'], ['a1', 'r1', 'Door D1, Room 1. Closer A.'], ['a2', 'r1', 'Door D2, Room 1. Closer C.'], [null, 'r2', 'Notes'],
  ]);
});

test('chunking: each section of a spec (heading + its text) is its own passage', () => {
  const chunks = chunkPages(
    ['Site specification\nHinges\nWide doors get 4 butts.\nNarrow doors get 3.\nPainting\nFrames: two coats.\nHot work\nA permit is needed.'],
    [], [],
  );
  // The document title stays with the first section; then one passage per section.
  assert.deepEqual(chunks.map((c) => c.content.split('\n').slice(0, 2).join(' / ')), [
    'Site specification / Hinges', 'Painting / Frames: two coats.', 'Hot work / A permit is needed.',
  ]);
});
