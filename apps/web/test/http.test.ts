/** The HTTP layer: input checks, JSON shapes and error codes, with sign-in replaced by a test user. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { setAuthenticatorForTests } from '../lib/http';
import * as records from '../app/api/projects/[projectId]/records/route';
import * as evidence from '../app/api/projects/[projectId]/evidence/route';
import * as uploadUrl from '../app/api/projects/[projectId]/evidence/upload-url/route';
import * as locations from '../app/api/projects/[projectId]/locations/route';
import * as search from '../app/api/projects/[projectId]/documents/search/route';
import * as recordById from '../app/api/records/[id]/route';
import * as transitions from '../app/api/records/[id]/transitions/route';
import { AppError } from '../lib/errors';

const P = IDS.project;
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const req = (method: string, url: string, body?: unknown, user = IDS.workerA) =>
  new Request(`http://test${url}`, { method, headers: { 'content-type': 'application/json', 'x-test-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });

test('HTTP: capture, draft, approve and read back', async () => {
  const db = await createTestDb();
  setAuthenticatorForTests(async (r) => {
    const u = r.headers.get('x-test-user');
    if (!u) throw new AppError('UNAUTHENTICATED', 'sign in first');
    return as(db, u);
  });

  const noAuth = await locations.GET(new Request(`http://test/api/projects/${P}/locations`), params({ projectId: P }));
  assert.equal(noAuth.status, 401);

  const loc = await (await locations.GET(req('GET', `/api/projects/${P}/locations?q=Room%20214`), params({ projectId: P }))).json();
  assert.equal(loc.matches[0].id, IDS.room214);

  const clientId = cid();
  const up = await (await uploadUrl.POST(req('POST', `/api/projects/${P}/evidence/upload-url`, { clientId, contentType: 'image/jpeg' }), params({ projectId: P }))).json();
  assert.match(up.fileRef, new RegExp(`^${P}/\\d{4}/\\d{2}/${clientId}\\.jpg$`));
  assert.ok(up.uploadUrl.startsWith('https://storage.test/upload/'));

  const ev = await (await evidence.POST(req('POST', `/api/projects/${P}/evidence`, { clientId, kind: 'photo', fileRef: up.fileRef, contentType: 'image/jpeg', locationId: IDS.room214, assetId: IDS.d214a, capturedAt: '2026-11-30T17:00:00Z' }), params({ projectId: P }))).json();
  assert.equal(ev.created, true);

  const bad = await records.POST(req('POST', `/api/projects/${P}/records`, { clientId: cid(), type: 'deficiency' }), params({ projectId: P }));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, 'INVALID');

  const draftRes = await records.POST(req('POST', `/api/projects/${P}/records`, {
    clientId: cid(), type: 'deficiency', locationId: IDS.room214, assetId: IDS.d214a, description: 'Closer is missing',
    evidenceIds: [ev.evidence.id], origin: 'crew_identified', locationSource: 'voice_confirmed',
  }), params({ projectId: P }));
  assert.equal(draftRes.status, 200);
  const draft = await draftRes.json();

  const forbidden = await transitions.POST(req('POST', `/api/records/${draft.record.id}/transitions`, { event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15' }), params({ id: draft.record.id }));
  assert.equal(forbidden.status, 403);
  const ok = await transitions.POST(req('POST', `/api/records/${draft.record.id}/transitions`, { event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15' }, IDS.supervisor), params({ id: draft.record.id }));
  assert.equal(ok.status, 200);
  const conflict = await transitions.POST(req('POST', `/api/records/${draft.record.id}/transitions`, { event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15' }, IDS.supervisor), params({ id: draft.record.id }));
  assert.equal(conflict.status, 409);

  const page = await (await recordById.GET(req('GET', `/api/records/${draft.record.id}`, undefined, IDS.supervisor), params({ id: draft.record.id }))).json();
  assert.equal(page.statusLabel, 'Open');
  assert.equal(page.locationPath, 'Building A / Level 2 / Room 214');
  assert.equal(page.asset.tag, 'D214A');
  assert.equal(page.evidence[0].url, `https://storage.test/download/${up.fileRef}`);
  assert.deepEqual(page.availableEvents, []);

  const list = await (await records.GET(req('GET', `/api/projects/${P}/records?status=open`, undefined, IDS.supervisor), params({ projectId: P }))).json();
  assert.equal(list.records.length, 1);

  const s = await (await search.POST(req('POST', `/api/projects/${P}/documents/search`, { question: 'Which closer is specified here?', assetId: IDS.d214a }), params({ projectId: P }))).json();
  assert.equal(s.passages[0].revision, 'Rev C');

  const missing = await recordById.GET(req('GET', `/api/records/${cid()}`), params({ id: cid() }));
  assert.equal(missing.status, 404);
});
