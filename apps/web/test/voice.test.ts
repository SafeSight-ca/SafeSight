/** Phase 2: one voice turn from the glasses, with a fake speech-to-text. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, cid, createTestDb, IDS } from './helpers';
import { askIntent, cleanTranscript, descriptionFrom } from '../lib/voice/intent';
import { handleVoice } from '../lib/services/voice';
import { createEvidence } from '../lib/services/evidence';
import { getRecord, transitionRecord } from '../lib/services/records';
import { getMe } from '../lib/services/me';
import type { Transcriber } from '../lib/voice/transcriber';
import { AppError } from '../lib/errors';

const P = IDS.project;

/** Returns the scripted sentence for each audio file, and counts calls. */
function fakeTranscriber(script: Record<string, string>) {
  const calls: { fileName: string; prompt?: string }[] = [];
  const t: Transcriber = {
    async transcribe(_audio, opts) {
      calls.push({ fileName: opts.fileName, prompt: opts.prompt });
      const text = script[opts.fileName];
      if (text === undefined) throw new Error(`no script for ${opts.fileName}`);
      return { text, model: 'fake-whisper' };
    },
  };
  return { t, calls };
}

async function voiceNote(ctx: ReturnType<typeof as>, name: string) {
  return (await createEvidence(ctx, { clientId: cid(), projectId: P, kind: 'voice_note', fileRef: `${P}/2026/11/${name}`, contentType: 'audio/wav', locationId: IDS.room214 })).evidence.id;
}
async function photo(ctx: ReturnType<typeof as>) {
  return (await createEvidence(ctx, { clientId: cid(), projectId: P, kind: 'photo', fileRef: `${P}/2026/11/${cid()}.jpg`, locationId: IDS.room214, assetId: IDS.d214a })).evidence.id;
}

test('fixed commands: cleaning, descriptions, questions', () => {
  assert.equal(cleanTranscript(' Thank you. '), '');
  assert.equal(cleanTranscript('you'), '');
  assert.equal(cleanTranscript('...'), '');
  assert.equal(cleanTranscript('The closer is missing.'), 'The closer is missing.');
  assert.equal(descriptionFrom('Capture this. The closer is missing.'), 'The closer is missing');
  assert.equal(descriptionFrom('capture this, the closer is missing'), 'The closer is missing');
  assert.equal(descriptionFrom('Log this: hinge screws loose'), 'Hinge screws loose');
  assert.equal(descriptionFrom('Take a photo of the frame damage.'), 'The frame damage');
  assert.equal(descriptionFrom('The closer arm is bent'), 'The closer arm is bent');
  assert.equal(askIntent('What is still open here?'), 'open_items');
  assert.equal(askIntent("what's open"), 'open_items');
  assert.equal(askIntent('What do I need to do here?'), 'my_tasks');
  assert.equal(askIntent('How tall is the door?'), 'unknown');
});

test('capture: photo + "capture this, the closer is missing" makes a draft and a spoken reply', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA);
  const { t, calls } = fakeTranscriber({ 'v1.wav': 'Capture this. The closer is missing.' });
  const photoId = await photo(A);
  const voiceId = await voiceNote(A, 'v1.wav');
  const recordClientId = cid();
  const input = { projectId: P, mode: 'capture' as const, voiceEvidenceId: voiceId, photoEvidenceId: photoId, locationId: IDS.room214, assetId: IDS.d214a, recordClientId };

  const r = await handleVoice(A, t, input);
  assert.equal(r.intent, 'capture');
  assert.deepEqual(r.missingFields, []);
  assert.equal(r.message.speak, 'Saved. Door D214A: the closer is missing.');
  assert.equal(r.message.display, 'Draft saved · D214A');
  assert.match(calls[0].prompt ?? '', /D214A, D214B/, 'door tags in the room help the speech model');

  const rec = await getRecord(as(db, IDS.supervisor), { recordId: r.recordId! });
  assert.equal(rec.record.description, 'The closer is missing');
  assert.equal(rec.record.work_status, 'draft');
  assert.deepEqual(rec.evidence.map((e) => e.kind).sort(), ['photo', 'voice_note']);
  assert.equal(rec.evidence.find((e) => e.kind === 'voice_note')?.transcript, 'Capture this. The closer is missing.');

  // The phone retries after a dropped connection: same record, no second Whisper call.
  const again = await handleVoice(A, t, input);
  assert.equal(again.recordId, r.recordId);
  assert.equal(calls.length, 1);
});

test('capture with nothing heard: photo is kept and ONE question is asked; the answer fills it in', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA);
  const { t } = fakeTranscriber({ 'quiet.wav': 'Thank you.', 'answer.wav': 'The closer arm is bent.' });
  const r = await handleVoice(A, t, {
    projectId: P, mode: 'capture', voiceEvidenceId: await voiceNote(A, 'quiet.wav'), photoEvidenceId: await photo(A),
    locationId: IDS.room214, assetId: IDS.d214a, recordClientId: cid(),
  });
  assert.deepEqual(r.missingFields, ['description']);
  assert.equal(r.message.speak, 'Photo saved. What is wrong?');

  const ans = await handleVoice(A, t, { projectId: P, mode: 'answer', voiceEvidenceId: await voiceNote(A, 'answer.wav'), locationId: IDS.room214, recordId: r.recordId });
  assert.equal(ans.message.speak, 'Thanks. Saved: the closer arm is bent.');
  assert.deepEqual(ans.missingFields, []);
  const rec = await getRecord(A, { recordId: r.recordId! });
  assert.equal(rec.record.description, 'The closer arm is bent');
  assert.equal(rec.evidence.length, 3);
});

test('capture without a door picked asks which door', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA);
  const { t } = fakeTranscriber({ 'v.wav': 'Hinge screws are loose' });
  const r = await handleVoice(A, t, { projectId: P, mode: 'capture', voiceEvidenceId: await voiceNote(A, 'v.wav'), photoEvidenceId: await photo(A), locationId: IDS.room214, recordClientId: cid() });
  assert.deepEqual(r.missingFields, ['asset']);
  assert.equal(r.message.speak, 'Photo saved. Which door is this?');
});

test('ask: "what is still open here" and "what do I need to do here"', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), B = as(db, IDS.workerB), SUP = as(db, IDS.supervisor), DOOR = as(db, IDS.contractor);
  const { t } = fakeTranscriber({
    'cap.wav': 'Capture this, the closer is missing',
    'open.wav': 'What is still open here?',
    'empty.wav': 'What is still open here?',
    'tasks.wav': 'What do I need to do here?',
    'huh.wav': 'How tall is this door?',
  });
  const nothing = await handleVoice(B, t, { projectId: P, mode: 'ask', voiceEvidenceId: await voiceNote(B, 'empty.wav'), locationId: IDS.room214 });
  assert.equal(nothing.message.speak, 'Nothing is open in Room 214.');

  const cap = await handleVoice(A, t, { projectId: P, mode: 'capture', voiceEvidenceId: await voiceNote(A, 'cap.wav'), photoEvidenceId: await photo(A), locationId: IDS.room214, assetId: IDS.d214a, recordClientId: cid() });
  await transitionRecord(SUP, { recordId: cap.recordId!, event: 'approve', ownerId: IDS.contractor, dueDate: '2026-12-15', instruction: 'Install the specified closer' });

  const open = await handleVoice(B, t, { projectId: P, mode: 'ask', voiceEvidenceId: await voiceNote(B, 'open.wav'), locationId: IDS.room214 });
  assert.equal(open.intent, 'open_items');
  assert.equal(open.message.speak, 'One open item in Room 214. Door D214A, the closer is missing. Status: open.');

  const tasks = await handleVoice(DOOR, t, { projectId: P, mode: 'ask', voiceEvidenceId: await voiceNote(DOOR, 'tasks.wav'), locationId: IDS.room214 });
  assert.equal(tasks.intent, 'my_tasks');
  assert.equal(tasks.message.speak, 'One task: install the specified closer on D214A. Due December 15.');

  const huh = await handleVoice(B, t, { projectId: P, mode: 'ask', voiceEvidenceId: await voiceNote(B, 'huh.wav'), locationId: IDS.room214 });
  assert.equal(huh.intent, 'unknown');
  assert.match(huh.message.speak, /what is still open here/);
});

test('voice rules: own notes only, retries, speech-to-text failure keeps the evidence', async () => {
  const db = await createTestDb();
  const A = as(db, IDS.workerA), B = as(db, IDS.workerB);
  const { t } = fakeTranscriber({ 'a.wav': 'Capture this, the closer is missing' });
  const v = await voiceNote(A, 'a.wav');
  await assert.rejects(handleVoice(B, t, { projectId: P, mode: 'ask', voiceEvidenceId: v, locationId: IDS.room214 }), (e: unknown) => e instanceof AppError && e.code === 'NOT_ALLOWED');
  await assert.rejects(handleVoice(A, t, { projectId: P, mode: 'capture', voiceEvidenceId: v, locationId: IDS.room214 }), (e: unknown) => e instanceof AppError && e.code === 'INVALID');

  const failing: Transcriber = { transcribe: async () => { throw new AppError('CONFLICT', 'speech-to-text failed (503)'); } };
  const v2 = await voiceNote(A, 'b.wav');
  await assert.rejects(handleVoice(A, failing, { projectId: P, mode: 'capture', voiceEvidenceId: v2, photoEvidenceId: await photo(A), locationId: IDS.room214, assetId: IDS.d214a, recordClientId: cid() }));
  const kept = await db.query('select transcript from evidence where id = $1', [v2]);
  assert.equal(kept.length, 1, 'the voice note is still saved');
  assert.equal(kept[0].transcript, null, 'and can be transcribed on the next try');
});

test('me: the user and their projects with role', async () => {
  const db = await createTestDb();
  const me = await getMe(as(db, IDS.contractor));
  assert.equal(me.user.name, 'Door contractor');
  assert.deepEqual(me.projects.map((p) => [p.name, p.role]), [['Demo Tower', 'assignee']]);
  assert.equal((await getMe(as(db, IDS.stranger))).projects.length, 0);
});
