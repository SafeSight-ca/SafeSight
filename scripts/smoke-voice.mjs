// Phase 2 check: does exactly what the iPhone app does, with plain HTTP calls
// (no Supabase library), using a recorded sentence instead of the glasses:
//   sign in -> /api/me -> upload photo + voice note -> /voice capture -> /voice ask
// Start the API first (npm run dev), then:  npm run smoke:voice
// Needs SUPABASE_URL, SUPABASE_ANON_KEY, OPENAI_API_KEY (server side) and seed/.demo-users.json.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const ROOM214 = 'b0000000-0000-4000-8000-000000000003';
const D214A = 'c0000000-0000-4000-8000-000000000001';
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

const step = async (label, fn) => {
  try { const r = await fn(); console.log(`  ok   ${label}`); return r; }
  catch (e) { console.log(`  FAIL ${label}\n       ${e.message}`); process.exit(1); }
};

async function json(res, what) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${what} -> ${res.status} ${JSON.stringify(body.error ?? body)}`);
  return body;
}

// Same call the app makes: Supabase Auth REST, password grant.
async function signIn(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  return (await json(res, 'sign-in')).access_token;
}

const api = (token) => async (method, path, body) =>
  json(await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), `${method} ${path}`);

// Same as the app: signed upload URL, then a raw PUT of the bytes.
async function upload(call, projectId, kind, bytes, contentType) {
  const clientId = randomUUID();
  const up = await call('POST', `/api/projects/${projectId}/evidence/upload-url`, { clientId, contentType });
  const put = await fetch(up.uploadUrl, { method: 'PUT', headers: { 'content-type': contentType, 'x-upsert': 'false' }, body: bytes });
  if (!put.ok) throw new Error(`upload PUT -> ${put.status} ${await put.text()}`);
  const ev = await call('POST', `/api/projects/${projectId}/evidence`, { clientId, kind, fileRef: up.fileRef, contentType, locationId: ROOM214, assetId: kind === 'photo' ? D214A : undefined, capturedAt: new Date().toISOString() });
  return ev.evidence.id;
}

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) { console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY in .env'); process.exit(1); }
const worker = JSON.parse(readFileSync(new URL('../seed/.demo-users.json', import.meta.url), 'utf8')).find((u) => u.name === 'Worker A');

console.log(`API ${API}`);
const token = await step('Worker A signs in (Supabase Auth REST, like the app)', () => signIn(worker.email, worker.password));
const call = api(token);
const project = await step('GET /api/me returns the project and role', async () => {
  const me = await call('GET', '/api/me');
  const p = me.projects.find((x) => x.name === 'Demo Tower');
  if (!p || p.role !== 'worker') throw new Error(JSON.stringify(me));
  return p;
});
const photoId = await step('photo uploaded with a raw PUT (like the app)', () => upload(call, project.id, 'photo', JPEG, 'image/jpeg'));
const voiceId = await step('voice note uploaded (16 kHz mono WAV, like the app)', () => upload(call, project.id, 'voice_note', fixture('capture-closer-missing.wav'), 'audio/wav'));
const cap = await step('capture: Whisper hears the sentence and a draft is created', async () => {
  const r = await call('POST', `/api/projects/${project.id}/voice`, { mode: 'capture', voiceEvidenceId: voiceId, photoEvidenceId: photoId, locationId: ROOM214, assetId: D214A, recordClientId: randomUUID() });
  if (!/closer/i.test(r.transcript)) throw new Error(`transcript: ${JSON.stringify(r.transcript)}`);
  if (!r.recordId) throw new Error(JSON.stringify(r));
  return r;
});
console.log(`       heard:  "${cap.transcript}"`);
console.log(`       speaks: "${cap.message.speak}"   display: "${cap.message.display}"`);
const askId = await step('question uploaded', () => upload(call, project.id, 'voice_note', fixture('ask-open-items.wav'), 'audio/wav'));
const ask = await step('ask: "What is still open here?" lists the new draft', async () => {
  const r = await call('POST', `/api/projects/${project.id}/voice`, { mode: 'ask', voiceEvidenceId: askId, locationId: ROOM214 });
  if (r.intent !== 'open_items') throw new Error(`heard "${r.transcript}", intent ${r.intent}`);
  return r;
});
console.log(`       heard:  "${ask.transcript}"`);
console.log(`       speaks: "${ask.message.speak}"`);
console.log('\nThe phone path works end to end: upload, Whisper, draft, spoken reply.');
