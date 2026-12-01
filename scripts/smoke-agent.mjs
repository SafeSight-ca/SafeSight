// Phase 4 check against a running API (local or Vercel), with the REAL model:
// typed turns, then a recorded voice note + photo, exactly like the glasses will send.
//   npm run dev   (in another terminal)   then:   npm run smoke:agent
//   API_URL=https://safe-sight-kappa.vercel.app npm run smoke:agent
// Needs SUPABASE_URL, SUPABASE_ANON_KEY, seed/.demo-users.json, and on the server
// AI_GATEWAY_API_KEY and OPENAI_API_KEY.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = process.env;
const API = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');

let failed = false;
const say = (label, r, ms) => console.log(`  ${label}\n       speaks: "${r.message.speak}"   (${(ms / 1000).toFixed(1)} s, tools: ${r.toolCalls.map((c) => c.tool + (c.ok ? '' : `!${c.code}`)).join(', ') || '-'})`);
const check = (ok, what) => { if (!ok) { failed = true; console.log(`  FAIL ${what}`); } };

async function json(res, what) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${what} -> ${res.status} ${JSON.stringify(body.error ?? body)}`);
  return body;
}
async function signIn(email, password) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  return (await json(res, 'sign-in')).access_token;
}
const api = (token) => async (method, path, body) =>
  json(await fetch(`${API}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), `${method} ${path}`);

async function upload(call, projectId, kind, bytes, contentType) {
  const clientId = randomUUID();
  const up = await call('POST', `/api/projects/${projectId}/evidence/upload-url`, { clientId, contentType });
  const put = await fetch(up.uploadUrl, { method: 'PUT', headers: { 'content-type': contentType, 'x-upsert': 'false' }, body: bytes });
  if (!put.ok) throw new Error(`upload PUT -> ${put.status} ${await put.text()}`);
  return (await call('POST', `/api/projects/${projectId}/evidence`, { clientId, kind, fileRef: up.fileRef, contentType, capturedAt: new Date().toISOString() })).evidence.id;
}

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) { console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY in .env'); process.exit(1); }
const worker = JSON.parse(readFileSync(new URL('../seed/.demo-users.json', import.meta.url), 'utf8')).find((u) => u.name === 'Worker A');
console.log(`API ${API}`);
const call = api(await signIn(worker.email, worker.password));
const me = await call('GET', '/api/me');
const P = me.projects.find((x) => x.name === 'Demo Tower').id;

const turn = async (label, body) => {
  const t = Date.now();
  try {
    const r = await call('POST', `/api/projects/${P}/agent`, body);
    say(label, r, Date.now() - t);
    if (r.degraded) { failed = true; console.log('  FAIL the model call failed on the server (check AI_GATEWAY_API_KEY there)'); process.exit(1); }
    return r;
  } catch (e) { console.log(`  FAIL ${label}\n       ${e.message}`); process.exit(1); }
};

let r = await turn('"I\'m on Level 2, Room 214."', { text: "I'm on Level 2, Room 214.", newSession: true });
check(r.state.pendingLocation?.name === 'Room 214' && !r.state.location, 'the room waits for a yes');
r = await turn('"Yes."', { text: 'Yes.' });
check(r.state.location?.name === 'Room 214', 'Room 214 is confirmed');
r = await turn('"Work on door D214A."', { text: 'Work on door D214A.' });
check(r.state.asset?.tag === 'D214A', 'door D214A is active');
r = await turn('"Which closer is specified here?"', { text: 'Which closer is specified here?' });
check(/rev c/i.test(r.message.speak) && !/rev b/i.test(r.message.speak), 'answer cites Rev C only');

const photoId = await upload(call, P, 'photo', JPEG, 'image/jpeg');
const voiceId = await upload(call, P, 'voice_note', fixture('capture-closer-missing.wav'), 'audio/wav');
r = await turn('voice + photo: "Capture this. The closer is missing."', { voiceEvidenceId: voiceId, photoEvidenceId: photoId });
console.log(`       heard:  "${r.transcript}"`);
check(r.toolCalls.some((c) => c.tool === 'draft_record' && c.ok), 'a draft was made');
check(!!r.state.recordId, 'the conversation knows the record');
if (r.state.recordId) {
  const rec = await call('GET', `/api/records/${r.state.recordId}`);
  check(rec.record.work_status === 'draft' && rec.asset?.tag === 'D214A', 'the draft is on D214A');
  check(rec.history.some((h) => h.actor_type === 'ai'), 'History marks the agent');
}
console.log(failed ? '\nSome checks failed (see above).' : '\nThe agent works end to end: typed turns, voice + photo, draft on D214A.');
process.exit(failed ? 1 : 0);
