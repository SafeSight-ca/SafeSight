import { one, withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import type { Transcriber } from '../voice/transcriber';
import { askIntent, cleanTranscript, descriptionFrom, type Intent } from '../voice/intent';
import { replies } from '../voice/replies';
import type { Message } from '@safesight/tools';
import { createDraft, findOpenItems, updateRecord, type LocationSource } from './records';
import { linkEvidence } from './evidence';
import { getMyTasks } from './tasks';

export interface VoiceInput {
  projectId: string;
  /** What the wearer pressed: capture (photo + note), ask (a question), answer (reply to our one question). */
  mode: 'capture' | 'ask' | 'answer';
  voiceEvidenceId: string;
  photoEvidenceId?: string;
  locationId: string;
  assetId?: string;
  locationSource?: LocationSource;
  /** capture: client-generated id of the new record, so a retry never makes a second one. */
  recordClientId?: string;
  /** answer: the record whose question is being answered. */
  recordId?: string;
  type?: string;
}

export interface VoiceResult {
  transcript: string;
  intent: Intent;
  message: Message;
  recordId?: string;
  missingFields?: string[];
}

/** Turns a saved voice note into text once (retries reuse the stored transcript). */
export async function transcriptOf(ctx: Ctx, transcriber: Transcriber, input: { projectId: string; voiceEvidenceId: string; locationId?: string }): Promise<string> {
  const ev = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const e = await one<{ id: string; project_id: string; kind: string; captured_by: string; transcript: string | null; file_ref: string | null; content_type: string | null }>(
      tx, 'select id, project_id, kind::text, captured_by, transcript, file_ref, content_type from evidence where id = $1', [input.voiceEvidenceId]);
    if (!e || e.project_id !== input.projectId) throw notFound('voice note');
    if (e.kind !== 'voice_note') throw invalid('voiceEvidenceId must be a voice note');
    if (e.captured_by !== ctx.userId) throw notAllowed('you can only send your own voice notes');
    // Site words for the speech model: door tags in this room spell better when listed.
    const tags = input.locationId
      ? await tx.query<{ tag: string }>('select tag from assets where location_id = $1 order by tag limit 20', [input.locationId])
      : [];
    return { ...e, prompt: `Construction site note. Door, closer, hinge, lockset, frame. ${tags.map((t) => t.tag).join(', ')}.` };
  });
  if (ev.transcript !== null && ev.transcript !== undefined) return ev.transcript;
  if (!ev.file_ref) throw invalid('the voice note has no audio file');
  if (!ctx.storage) throw new AppError('CONFLICT', 'file storage is not configured');
  const audio = await ctx.storage.download(ev.file_ref);
  const fileName = ev.file_ref.split('/').pop() ?? 'audio.wav';
  const result = await transcriber.transcribe(audio.data, { contentType: ev.content_type ?? audio.contentType, fileName, prompt: ev.prompt });
  // Stored once; evidence is frozen after that (see migration 0001).
  await withActor(ctx.db, actorOf(ctx), (tx) =>
    tx.query('update evidence set transcript = $2, transcript_model = $3 where id = $1 and transcript is null', [ev.id, result.text, result.model]));
  return result.text;
}

async function locationName(ctx: Ctx, locationId: string): Promise<string> {
  return withActor(ctx.db, actorOf(ctx), async (tx) => (await one<{ name: string }>(tx, 'select name from locations where id = $1', [locationId]))?.name ?? 'this area');
}

/**
 * One voice turn from the glasses. Capture first: the photo and the audio are
 * already saved before this runs, so nothing is lost if speech-to-text fails.
 */
export async function handleVoice(ctx: Ctx, transcriber: Transcriber, input: VoiceInput): Promise<VoiceResult> {
  const raw = await transcriptOf(ctx, transcriber, input);
  const text = cleanTranscript(raw);

  if (input.mode === 'capture') {
    if (!input.recordClientId) throw invalid('recordClientId is required for capture');
    const description = descriptionFrom(text);
    const evidenceIds = [input.photoEvidenceId, input.voiceEvidenceId].filter((x): x is string => !!x);
    const draft = await createDraft(ctx, {
      clientId: input.recordClientId,
      projectId: input.projectId,
      type: input.type ?? 'deficiency',
      locationId: input.locationId,
      assetId: input.assetId,
      description: description || undefined,
      evidenceIds,
      origin: 'crew_identified',
      locationSource: input.locationSource ?? 'voice_confirmed',
    });
    const record = draft.record as { id: string; asset_id: string | null; description: string | null };
    // Ask ONE question when something required is missing (design rule 2).
    const missing = draft.missingFields;
    if (missing.length) {
      const def = await withActor(ctx.db, actorOf(ctx), (tx) =>
        one<{ definition: { missing_field_prompts?: Record<string, string> } }>(tx,
          'select w.definition from records r join workflow_definitions w on w.id = r.workflow_definition_id where r.id = $1', [record.id]));
      const prompt = def?.definition.missing_field_prompts?.[missing[0]] ?? `Please add the ${missing[0]}.`;
      return { transcript: raw, intent: 'capture', message: replies.needsAnswer(prompt, !!input.photoEvidenceId), recordId: record.id, missingFields: missing };
    }
    const tag = input.assetId
      ? await withActor(ctx.db, actorOf(ctx), async (tx) => (await one<{ tag: string }>(tx, 'select tag from assets where id = $1', [input.assetId]))?.tag ?? null)
      : null;
    return {
      transcript: raw, intent: 'capture',
      message: replies.saved(tag, record.description ?? description, draft.existingOpen.length),
      recordId: record.id, missingFields: [],
    };
  }

  if (input.mode === 'answer') {
    if (!input.recordId) throw invalid('recordId is required for answer');
    if (!text) return { transcript: raw, intent: 'answer', message: replies.notHeard(), recordId: input.recordId };
    const description = descriptionFrom(text);
    const upd = await updateRecord(ctx, { recordId: input.recordId, description });
    await linkEvidence(ctx, { recordId: input.recordId, evidenceId: input.voiceEvidenceId, purpose: 'supporting' });
    return { transcript: raw, intent: 'answer', message: replies.answered(description), recordId: input.recordId, missingFields: upd.missingFields };
  }

  // ask
  if (!text) return { transcript: raw, intent: 'unknown', message: replies.notHeard() };
  const intent = askIntent(text);
  const name = await locationName(ctx, input.locationId);
  if (intent === 'open_items') {
    const open = await findOpenItems(ctx, { projectId: input.projectId, locationId: input.locationId });
    return { transcript: raw, intent, message: replies.openItems(name, open.records as never) };
  }
  if (intent === 'my_tasks') {
    const t = await getMyTasks(ctx, { projectId: input.projectId, locationId: input.locationId });
    return { transcript: raw, intent, message: replies.myTasks(name, t.actions as never, t.evidenceRequests as never) };
  }
  return { transcript: raw, intent: 'unknown', message: replies.unknownQuestion() };
}
