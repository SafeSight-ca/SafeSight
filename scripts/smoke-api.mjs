// Runs the door D214A demo against a running API and the real Supabase project:
// sign-in, photo upload to storage, draft, approve, repair, open items, close.
// Start the API first (npm run dev), then:  npm run smoke
// Needs SUPABASE_URL, SUPABASE_ANON_KEY in .env and seed/.demo-users.json (from npm run db:users).
// API_URL defaults to http://localhost:3000 (set it to your Vercel URL to test a deployment).
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const P = 'a0000000-0000-4000-8000-000000000001';
const ROOM214 = 'b0000000-0000-4000-8000-000000000003';
const D214A = 'c0000000-0000-4000-8000-000000000001';
if (!SUPABASE_URL || !SUPABASE_ANON_KEY) { console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY in .env'); process.exit(1); }

const users = JSON.parse(readFileSync(new URL('../seed/.demo-users.json', import.meta.url), 'utf8'));
const who = (role, name) => users.find((u) => u.role === role && (!name || u.name === name));

async function signIn(u) {
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const { data, error } = await sb.auth.signInWithPassword({ email: u.email, password: u.password });
  if (error) throw new Error(`sign-in ${u.email}: ${error.message}`);
  return { sb, token: data.session.access_token, id: data.user.id };
}

async function call(user, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${user.token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json.error ?? json)}`);
  return json;
}

// A 1x1 JPEG, so the upload is real but tiny.
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

async function upload(user, kind = 'photo') {
  const clientId = randomUUID();
  const up = await call(user, 'POST', `/api/projects/${P}/evidence/upload-url`, { clientId, contentType: 'image/jpeg' });
  const { error } = await user.sb.storage.from('evidence').uploadToSignedUrl(up.fileRef, up.token, JPEG, { contentType: 'image/jpeg' });
  if (error) throw new Error(`storage upload: ${error.message}`);
  const ev = await call(user, 'POST', `/api/projects/${P}/evidence`, { clientId, kind, fileRef: up.fileRef, contentType: 'image/jpeg', locationId: ROOM214, assetId: D214A });
  return ev.evidence.id;
}

const step = async (label, fn) => {
  try { const r = await fn(); console.log(`  ok   ${label}`); return r; }
  catch (e) { console.log(`  FAIL ${label}\n       ${e.message}`); process.exit(1); }
};

console.log(`API ${API}`);
await step('API is up', async () => { const r = await fetch(`${API}/api/health`); if (!r.ok) throw new Error(`status ${r.status}`); });
const A = await step('Worker A signs in', () => signIn(who('worker', 'Worker A')));
const B = await step('Worker B signs in', () => signIn(who('worker', 'Worker B')));
const SUP = await step('Supervisor signs in', () => signIn(who('reviewer')));
const DOOR = await step('Door contractor signs in', () => signIn(who('assignee')));

await step('Worker A confirms Room 214', async () => {
  const r = await call(A, 'GET', `/api/projects/${P}/locations?q=${encodeURIComponent('Level 2, Room 214')}`);
  if (r.matches[0]?.id !== ROOM214) throw new Error(JSON.stringify(r));
});
await step('closer question answered from Rev C', async () => {
  const r = await call(A, 'POST', `/api/projects/${P}/documents/search`, { question: 'Which closer is specified here?', assetId: D214A, locationId: ROOM214 });
  if (r.passages[0]?.revision !== 'Rev C') throw new Error(JSON.stringify(r));
});
const photo = await step('photo uploaded to storage and saved', () => upload(A));
const draft = await step('draft deficiency created', () => call(A, 'POST', `/api/projects/${P}/records`, {
  clientId: randomUUID(), type: 'deficiency', locationId: ROOM214, assetId: D214A, description: 'Closer is missing (smoke test)',
  evidenceIds: [photo], origin: 'crew_identified', locationSource: 'voice_confirmed',
}));
const id = draft.record.id;
await step('worker cannot approve (403)', async () => {
  try { await call(A, 'POST', `/api/records/${id}/transitions`, { event: 'approve', ownerId: DOOR.id, dueDate: '2030-01-01' }); }
  catch (e) { if (/-> 403/.test(e.message)) return; throw e; }
  throw new Error('approve was allowed');
});
await step('supervisor approves and assigns the contractor', () => call(SUP, 'POST', `/api/records/${id}/transitions`, { event: 'approve', ownerId: DOOR.id, dueDate: '2030-01-01', instruction: 'Install the specified closer' }));
await step('contractor sees the task', async () => {
  const t = await call(DOOR, 'GET', `/api/projects/${P}/my-tasks?locationId=${ROOM214}`);
  if (!t.actions.some((a) => a.record_id === id)) throw new Error('task not found');
});
const repair = await step('contractor uploads a repair photo', () => upload(DOOR));
await step('contractor submits the repair', () => call(DOOR, 'POST', `/api/records/${id}/transitions`, { event: 'submit_repair', evidenceId: repair }));
await step('Worker B: "What is still open here?" shows it with the photo', async () => {
  const r = await call(B, 'GET', `/api/projects/${P}/open-items?locationId=${ROOM214}`);
  const item = r.records.find((x) => x.id === id);
  if (!item?.original_photo_url) throw new Error('missing item or photo URL');
  const img = await fetch(item.original_photo_url);
  if (!img.ok) throw new Error(`photo URL returned ${img.status}`);
});
await step('supervisor accepts: record closed', async () => {
  const r = await call(SUP, 'POST', `/api/records/${id}/transitions`, { event: 'accept_repair' });
  if (r.record.work_status !== 'closed') throw new Error(r.record.work_status);
});
await step('History has the whole story', async () => {
  const r = await call(SUP, 'GET', `/api/records/${id}`);
  const ev = r.history.map((h) => h.event);
  for (const e of ['record_created', 'decision:approve', 'decision:submit_repair', 'decision:accept_repair']) if (!ev.includes(e)) throw new Error(`missing ${e}`);
});
console.log('\nPhase 1 works end to end on your Supabase project.');
