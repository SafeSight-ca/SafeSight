import { createHash, randomUUID } from 'node:crypto';
import { tool } from 'ai';
import { z } from 'zod';
import { one, withActor } from '../db';
import { actorOf, type Ctx } from '../context';
import { AppError } from '../errors';
import { findAssets, findLocations, locationPaths } from '../services/places';
import { createEvidence, linkEvidence } from '../services/evidence';
import { searchDocuments } from '../services/documents';
import { createDraft, findOpenItems, getRecord, relinkRecord, submitForReview, transitionRecord, updateRecord } from '../services/records';
import { getMyTasks } from '../services/tasks';
import { answerStep, getRun, startChecklist, type RunView } from '../services/checklists';
import type { AgentState } from './session';
import { acceptSuggestionByCrew, checkPhoto, crewSaysNo, quickHazards, riskAbove } from '../services/hazards';
import { HAZARD_TYPES } from '../hazards/findings';
import { hazardModels } from '../hazards/models';
import { setMyWatchMode } from '../services/watch-mode';
import { localTime, waitingCaptures } from '../services/offline';

const hazardLabel = (t: string) => ((HAZARD_TYPES as Record<string, string>)[t] ?? t).toLowerCase();

export interface ToolCallLog { tool: string; input: unknown; ok: boolean; code?: string; detail?: string; ask?: string }

export interface AgentToolsContext {
  /** The person's own context, but acting as the AI: History marks every change as the agent's. */
  ctx: Ctx;
  projectId: string;
  state: AgentState;
  /** Evidence saved by the phone for this turn (capture first). */
  attachments: { evidenceId: string; kind: 'photo' | 'voice_note' }[];
  /** The words of this turn (typed, or the voice note's transcript). */
  text: string;
  log: ToolCallLog[];
  /** The project's record types (workflow names). */
  recordTypes?: string[];
}

/** Per-turn working memory of the tools (not saved). */
interface TurnScratch {
  /** Tools run one at a time, in the order the model called them, even when it calls several at once. */
  queue: Promise<unknown>;
  /** Evidence collected this turn (so it is never collected twice). */
  captured?: string[];
  /** The model called capture_evidence itself this turn (the worker is recording something new). */
  explicitCapture?: boolean;
  /** submit_repair read a repair back this turn (its yes must come in a later turn). */
  repairAsked?: boolean;
  /** check_area read hazards out this turn (the worker's yes must come in a later turn). */
  hazardsAsked?: boolean;
  /** answer_checklist_step questioned a pass this turn. */
  doubtAsked?: boolean;
}
const scratch = new WeakMap<AgentToolsContext, TurnScratch>();
const scratchOf = (t: AgentToolsContext) => {
  let s = scratch.get(t);
  if (!s) scratch.set(t, (s = { queue: Promise.resolve() }));
  return s;
};

type Ok = { ok: true } & Record<string, unknown>;
type Fail = { ok: false; code: string; detail: string; ask?: string };

/** Same input -> same id, so a retried turn never makes a second record. */
function stableId(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const fail = (code: string, detail: string, ask?: string): Fail => ({ ok: false, code, detail, ...(ask ? { ask } : {}) });

/** Runs one tool body, turning backend errors into answers the model can act on. */
function guarded<I>(t: AgentToolsContext, name: string, fn: (input: I) => Promise<Ok | Fail>) {
  const run = async (input: I): Promise<Ok | Fail> => {
    let out: Ok | Fail;
    try {
      out = await fn(input);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      out = fail(e.code, e.message);
    }
    t.log.push({ tool: name, input, ok: out.ok, ...(out.ok ? {} : { code: out.code, detail: out.detail, ...(out.ask ? { ask: out.ask } : {}) }) });
    return out;
  };
  // All tools share the conversation state: never run two at once.
  return (input: I): Promise<Ok | Fail> => {
    const s = scratchOf(t);
    const next = s.queue.then(() => run(input));
    s.queue = next.catch(() => undefined);
    return next;
  };
}

export function agentTools(t: AgentToolsContext) {
  const { ctx, projectId, state } = t;

  return {
    find_location: tool({
      description: 'Find a room or area from what the worker said (or a QR value). Then ask the worker to confirm it.',
      inputSchema: z.object({ query: z.string().describe('What the worker said, e.g. "Level 2, Room 214"') }),
      execute: guarded(t, 'find_location', async ({ query }: { query: string }) => {
        const { matches } = await findLocations(ctx, { projectId, query });
        if (!matches.length) return fail('NOT_FOUND', `no place matches "${query}"`, 'Which room are you in?');
        if (matches.length > 1) {
          delete state.pendingLocation;
          return fail('AMBIGUOUS', 'several places match', `Which one: ${matches.slice(0, 3).map((m) => m.path).join(', or ')}?`);
        }
        const m = matches[0];
        state.pendingLocation = { id: m.id, name: m.name, path: m.path };
        return { ok: true, match: { id: m.id, name: m.name, path: m.path }, next: `Ask the worker to confirm: "${m.name}, ${m.path.split(' / ').slice(-2, -1)[0] ?? ''}, right?"` };
      }),
    }),

    confirm_location: tool({
      description: 'Make a place the active room, ONLY after the worker said yes to it.',
      inputSchema: z.object({ locationId: z.string().optional().describe('Leave out to confirm the place waiting for confirmation') }),
      execute: guarded(t, 'confirm_location', async ({ locationId }: { locationId?: string }) => {
        const id = locationId ?? state.pendingLocation?.id;
        if (!id) return fail('INVALID', 'no place is waiting for confirmation', 'Which room are you in?');
        if (state.pendingLocation?.id !== id) return fail('INVALID', 'confirm only the place you asked the worker about');
        const p = state.pendingLocation;
        state.location = { id: p.id, name: p.name, path: p.path, source: 'voice_confirmed' };
        delete state.pendingLocation;
        if (state.asset) {
          const a = await withActor(ctx.db, actorOf(ctx), (tx) => one<{ location_id: string }>(tx, 'select location_id from assets where id = $1', [state.asset!.id]));
          if (a?.location_id !== p.id) delete state.asset;
        }
        // The worker already said yes to reporting hazards: save them now that the room is known.
        if (state.pendingHazards?.accepted !== undefined) {
          const filed = await fileHazards(t, state.pendingHazards.accepted);
          return { ok: true, active: { name: p.name, path: p.path }, hazardsReported: filed, say: `Room confirmed. ${filed.drafts === 1 ? 'The hazard is' : `The ${filed.drafts} hazards are`} saved as drafts.` };
        }
        return { ok: true, active: { name: p.name, path: p.path } };
      }),
    }),

    find_asset: tool({
      description: 'Find a door, window, panel or other item by its tag or what the worker said. A single match in the confirmed room becomes the active asset.',
      inputSchema: z.object({ query: z.string().describe('e.g. "door D214A"') }),
      execute: guarded(t, 'find_asset', async ({ query }: { query: string }) => {
        const { matches } = await findAssets(ctx, { projectId, query, locationId: state.location?.id });
        if (!matches.length) return fail('NOT_FOUND', `nothing matches "${query}"`, 'Which door or item is it? Say the tag on it.');
        const here = matches.filter((m) => m.in_location);
        if (here.length === 1) {
          const a = here[0];
          state.asset = { id: a.id, tag: a.tag, type: a.type };
          return { ok: true, active: { tag: a.tag, type: a.type, where: a.location_path } };
        }
        if (here.length > 1) return fail('AMBIGUOUS', 'several match in this room', `Which one: ${here.slice(0, 3).map((m) => m.tag).join(', or ')}?`);
        if (!state.location) {
          return fail('INVALID', 'no confirmed room yet', `${matches[0].tag} is in ${matches[0].location_path}. Are you there?`);
        }
        return fail('CONFLICT', `${matches.map((m) => `${m.tag} is in ${m.location_path}`).join('; ')}, not in ${state.location.name}`,
          `${matches[0].tag} is in ${matches[0].location_path.split(' / ').pop()}, not ${state.location.name}. Did you change rooms?`);
      }),
    }),

    capture_evidence: tool({
      description: 'Save what the worker is capturing NOW: collects this turn\'s photo and voice note, and saves a typed note when there is no voice note. Always call this first when the worker wants to record something.',
      inputSchema: z.object({ note: z.string().optional().describe('What the worker said about it, in their words') }),
      execute: guarded(t, 'capture_evidence', async ({ note }: { note?: string }) => {
        scratchOf(t).explicitCapture = true;
        return captureTurn(t, note);
      }),
    }),

    search_documents: tool({
      description: 'Search the CURRENT project documents (specs, schedules). Returns passages with title and revision. Answer only from these.',
      inputSchema: z.object({ question: z.string() }),
      execute: guarded(t, 'search_documents', async ({ question }: { question: string }) => {
        const { passages } = await searchDocuments(ctx, { projectId, question, locationId: state.location?.id, assetId: state.asset?.id });
        if (!passages.length) return fail('NO_APPROVED_SOURCE', 'no current document answers this');
        return { ok: true, passages: passages.map((p) => ({ title: p.title, revision: p.revision, text: p.content })) };
      }),
    }),

    find_open_items: tool({
      description: 'Open records (not closed or dismissed) for the active door or item, or else the confirmed room.',
      inputSchema: z.object({ scope: z.enum(['door', 'room']).optional().describe('Default: door if one is active, else room') }),
      execute: guarded(t, 'find_open_items', async ({ scope }: { scope?: 'door' | 'room' }) => {
        const useDoor = scope ? scope === 'door' : !!state.asset;
        if (!state.location && !(useDoor && state.asset)) return fail('INVALID', 'no confirmed room yet', 'Which room are you in?');
        const { records } = await findOpenItems(ctx, { projectId, ...(useDoor && state.asset ? { assetId: state.asset.id } : { locationId: state.location!.id }) });
        return {
          ok: true, where: useDoor && state.asset ? state.asset.tag : state.location!.name,
          items: (records as Array<Record<string, unknown>>).map((r) => ({ id: r.id, door: r.asset_tag, what: r.description ?? r.title, status: r.status_label })),
        };
      }),
    }),

    draft_record: tool({
      description: 'Create a DRAFT record in the confirmed room, on the active door or item if there is one, with the captured evidence. Never approves anything.',
      inputSchema: z.object({
        description: z.string().describe('Short: what is wrong, e.g. "Door closer missing"'),
        type: z.string().default('deficiency').describe('One of the record types listed in the instructions'),
        origin: z.enum(['crew_identified', 'ai_suggested_pending']),
        fields: z.record(z.string(), z.union([z.string(), z.number()])).optional().describe('Values for the type\'s fields, only what the worker said'),
      }),
      execute: guarded(t, 'draft_record', async ({ description, type, origin, fields }: { description: string; type: string; origin: 'crew_identified' | 'ai_suggested_pending'; fields?: Record<string, string | number> }) => {
        if (t.recordTypes && !t.recordTypes.includes(type)) return fail('INVALID', `unknown record type "${type}"; use one of: ${t.recordTypes.join(', ')}`);
        const sc = scratchOf(t);
        // An answer about the draft already open in this conversation is a correction, not a new record.
        if (state.recordId) {
          const open = await getRecord(ctx, { recordId: state.recordId }).catch(() => null);
          const incomplete = open && open.phase === 'initial' && open.missingFields.length > 0;
          const newPhoto = t.attachments.some((a) => a.kind === 'photo');
          if ((incomplete && !newPhoto) || (!t.attachments.length && !sc.explicitCapture && !state.evidenceIds?.length)) {
            return fail('CONFLICT', `the draft in this conversation${incomplete ? ` is still missing: ${open!.missingFields.join(', ')}. This answer belongs to it` : ' is already open and nothing new was captured'}. Change it with update_record (door: assetQuery, text: description); do not make a new draft`);
          }
        }
        // Capture first, whatever order the model called the tools in: this turn's photo goes on this draft.
        if (!sc.captured) {
          const c = await captureTurn(t);
          if (!c.ok && c.code !== 'INVALID') return c;
        }
        const evidenceIds = state.evidenceIds ?? [];
        if (!state.location) {
          return fail('MISSING_FIELDS', 'no confirmed room: the evidence is saved, the draft waits for the room', 'Which room is this?');
        }
        const { record, missingFields, existingOpen } = await createDraft(ctx, {
          clientId: evidenceIds.length ? stableId('record', ctx.userId, ...[...evidenceIds].sort()) : randomUUID(),
          projectId, type, origin, description, fields,
          locationId: state.location.id, assetId: state.asset?.id,
          locationSource: state.location.source, evidenceIds,
        });
        const r = record as { id: string };
        state.recordId = r.id;
        state.evidenceIds = [];
        const prompts = await missingPrompts(ctx, r.id, missingFields);
        const second = type === 'safety_observation' ? await secondOpinion(t, evidenceIds, fields) : undefined;
        return {
          ok: true, status: 'draft', missing: missingFields, ...(prompts[0] ? { ask: prompts[0] } : {}),
          ...(second ? { secondOpinion: second } : {}),
          ...(existingOpen.length ? { note: `This ${state.asset?.type ?? 'item'} already has ${existingOpen.length} other open record(s). Mention it.` } : {}),
        };
      }),
    }),

    update_record: tool({
      description: 'Correct or complete the record being worked on: description, fields (hazard type, risk level...), or the door or item (in the same room). Old values stay in History.',
      inputSchema: z.object({
        description: z.string().optional(),
        assetQuery: z.string().optional().describe('The tag, to set or change the door or item'),
        fields: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
      }),
      execute: guarded(t, 'update_record', async ({ description, assetQuery, fields }: { description?: string; assetQuery?: string; fields?: Record<string, string | number> }) => {
        if (!state.recordId) return fail('NOT_FOUND', 'no record in this conversation');
        // What the worker captured while answering (a note, a photo) goes on this record too.
        for (const evidenceId of state.evidenceIds ?? []) {
          await linkEvidence(ctx, { recordId: state.recordId, evidenceId, purpose: 'supporting' });
        }
        state.evidenceIds = [];
        if (state.checklistPhotoFor === state.recordId) delete state.checklistPhotoFor;
        if (assetQuery) {
          const { matches } = await findAssets(ctx, { projectId, query: assetQuery, locationId: state.location?.id });
          const here = matches.filter((m) => m.in_location);
          if (here.length !== 1) return fail(here.length ? 'AMBIGUOUS' : 'NOT_FOUND', 'not found in this room', 'Which door or item is it?');
          await relinkRecord(ctx, { recordId: state.recordId, assetId: here[0].id });
          state.asset = { id: here[0].id, tag: here[0].tag, type: here[0].type };
        }
        const upd = await updateRecord(ctx, { recordId: state.recordId, description, fields });
        const prompts = await missingPrompts(ctx, state.recordId, upd.missingFields);
        return { ok: true, missing: upd.missingFields, onRecord: await evidenceSummary(ctx, state.recordId), ...(prompts[0] ? { ask: prompts[0] } : {}) };
      }),
    }),

    request_evidence: tool({
      description: 'Ask the person who captured a record for a specific photo (reviewers only).',
      inputSchema: z.object({ instruction: z.string(), recordId: z.string().optional() }),
      execute: guarded(t, 'request_evidence', async ({ instruction, recordId }: { instruction: string; recordId?: string }) => {
        const id = recordId ?? state.recordId;
        if (!id) return fail('NOT_FOUND', 'which record?');
        await transitionRecord(ctx, { recordId: id, event: 'request_evidence', instruction });
        return { ok: true };
      }),
    }),

    submit_for_review: tool({
      description: 'Send the complete draft to the supervisor for review.',
      inputSchema: z.object({ recordId: z.string().optional() }),
      execute: guarded(t, 'submit_for_review', async ({ recordId }: { recordId?: string }) => {
        const id = recordId ?? state.recordId;
        if (!id) return fail('NOT_FOUND', 'no record in this conversation');
        try {
          const out = await submitForReview(ctx, { recordId: id });
          return { ok: true, queued: out.queued };
        } catch (e) {
          const d = e instanceof AppError ? (e.details as { prompts?: string[] } | undefined) : undefined;
          if (d?.prompts?.[0]) return fail('MISSING_FIELDS', (e as Error).message, d.prompts[0]);
          throw e;
        }
      }),
    }),

    get_my_tasks: tool({
      description: "The worker's own open work and photo requests, in the confirmed room (or everywhere if none).",
      inputSchema: z.object({ everywhere: z.boolean().optional() }),
      execute: guarded(t, 'get_my_tasks', async ({ everywhere }: { everywhere?: boolean }) => {
        const r = await getMyTasks(ctx, { projectId, locationId: everywhere ? undefined : state.location?.id });
        return {
          ok: true,
          work: (r.actions as Array<Record<string, unknown>>).map((a) => ({ recordId: a.record_id, door: a.asset_tag, what: a.instruction ?? a.description, due: a.due_date, overdue: a.overdue })),
          photoRequests: (r.evidenceRequests as Array<Record<string, unknown>>).map((q) => ({ recordId: q.record_id, door: q.asset_tag, asked: q.instruction })),
        };
      }),
    }),

    start_checklist: tool({
      description: 'Start (or continue) a step-by-step checklist: on the active door or item (for example door commissioning) or in the confirmed room (for example a safety walk). Returns the next step to ask.',
      inputSchema: z.object({ checklist: z.string().optional().describe('Its name, if the worker said one') }),
      execute: guarded(t, 'start_checklist', async ({ checklist }: { checklist?: string }) => {
        try {
          const { run, resumed } = await startChecklist(ctx, { projectId, assetId: state.asset?.id, locationId: state.location?.id, checklist });
          state.checklistRunId = run.id;
          delete state.checklistPhotoFor;
          return { ok: true, title: run.title, on: run.assetTag ?? run.locationPath.split(' / ').at(-1), resumed, ...nextOf(run) };
        } catch (e) {
          if (e instanceof AppError && e.code === 'INVALID') {
            const d = e.details as { ask?: string; need?: string } | undefined;
            return fail(d?.need ? 'MISSING_FIELDS' : 'INVALID', e.message, d?.ask);
          }
          throw e;
        }
      }),
    }),

    answer_checklist_step: tool({
      description: "Record the worker's answer to the current checklist step: pass, fail, na (not applicable), a reading (number), and this turn's photo. Returns the next step.",
      inputSchema: z.object({
        result: z.enum(['pass', 'fail', 'na']).optional(),
        reading: z.number().optional().describe('For steps that ask for a number'),
        note: z.string().optional().describe('What the worker said about a failure'),
        confirmed: z.boolean().optional().describe('true when the worker said "still a pass" after you asked about the AI doubt'),
      }),
      execute: guarded(t, 'answer_checklist_step', async ({ result, reading, note, confirmed }: { result?: 'pass' | 'fail' | 'na'; reading?: number; note?: string; confirmed?: boolean }) => {
        if (!state.checklistRunId) return fail('NOT_FOUND', 'no checklist in progress', 'Which checklist should we start?');
        const doubt = state.pendingStepDoubt?.runId === state.checklistRunId && !scratchOf(t).doubtAsked ? state.pendingStepDoubt : undefined;
        if (doubt) delete state.pendingStepDoubt;
        const photo = t.attachments.find((a) => a.kind === 'photo') ?? (doubt ? { evidenceId: doubt.evidenceId, kind: 'photo' as const } : undefined);
        // What this turn captured belongs to this answer, not to a later new draft.
        const sc = scratchOf(t);
        const thisTurn = new Set([...(sc.captured ?? []), ...t.attachments.map((a) => a.evidenceId)]);
        sc.captured = [...thisTurn];
        state.evidenceIds = (state.evidenceIds ?? []).filter((id) => !thisTurn.has(id));
        // The photo asked for after a failed step goes on that step's draft. Nothing else is answered.
        const waiting = state.checklistPhotoFor;
        delete state.checklistPhotoFor;
        if (waiting && photo) {
          await linkEvidence(ctx, { recordId: waiting, evidenceId: photo.evidenceId, purpose: 'supporting' });
          state.recordId = waiting;
          return { ok: true, photoAdded: 'The photo is on the deficiency draft for the failed step. No step was answered.', ...nextOf(await getRun(ctx, { runId: state.checklistRunId })) };
        }
        // A "pass" with a photo where the AI sees a possible hazard: ask once before saving (answers cannot be changed).
        if (result === 'pass' && photo && !confirmed && !doubt) {
          const seen = (await quickHazards(ctx, photo.evidenceId))?.filter((h) => h.risk_level !== 'low') ?? [];
          if (seen.length) {
            const h = seen.sort((a, b) => (riskAbove(a.risk_level, b.risk_level) ? -1 : 1))[0];
            state.pendingStepDoubt = { runId: state.checklistRunId, evidenceId: photo.evidenceId, note };
            sc.doubtAsked = true;
            return { ok: true, notSaved: true, askFirst: `The photo may show a ${hazardLabel(h.hazard_type)} hazard: ${h.reason}. Still a pass?`, why: 'AI suggestion, the worker decides. Ask once; save their answer next reply (pass with confirmed: true, or fail).' };
          }
        }
        try {
          const out = await answerStep(ctx, { runId: state.checklistRunId, result, value: reading, note: note ?? doubt?.note, evidenceId: photo?.evidenceId });
          if (out.createdRecordId) state.recordId = out.createdRecordId;
          if (out.createdRecordId && out.missing.includes('photo')) state.checklistPhotoFor = out.createdRecordId;
          const prompts = out.createdRecordId ? await missingPrompts(ctx, out.createdRecordId, out.missing) : [];
          return {
            ok: true, saved: { step: out.step.n, result: out.step.result, ...(out.step.value != null ? { reading: out.step.value } : {}) },
            ...(out.createdRecordId ? { createdDraft: 'deficiency draft made from the failed step', ...(prompts[0] ? { askFirst: prompts[0] } : {}) } : {}),
            ...nextOf(out.run),
          };
        } catch (e) {
          if (e instanceof AppError && e.code === 'INVALID') return fail('INVALID', e.message, (e.details as { ask?: string } | undefined)?.ask);
          throw e;
        }
      }),
    }),

    submit_repair: tool({
      description: "The worker says their assigned repair is done. Needs a photo of the finished repair. First call without confirmed: it returns a question to read back. Call again with confirmed: true only after the worker says yes in a later turn.",
      inputSchema: z.object({
        recordId: z.string().optional().describe('From get_my_tasks work; leave out if there is only one here'),
        confirmed: z.boolean().optional().describe('true when the worker said yes to the read-back (the yes must be in their reply after it)'),
      }),
      execute: guarded(t, 'submit_repair', async ({ recordId, confirmed }: { recordId?: string; confirmed?: boolean }) => {
        const sc = scratchOf(t);
        const photo = t.attachments.find((a) => a.kind === 'photo');
        if (photo) {
          // This photo is the repair photo: it must not also start a new draft.
          sc.captured = [...new Set([...(sc.captured ?? []), photo.evidenceId])];
          state.evidenceIds = (state.evidenceIds ?? []).filter((id) => id !== photo.evidenceId);
        }
        const pending = state.pendingRepair;

        if (confirmed) {
          if (!pending || sc.repairAsked) return fail('INVALID', 'read the repair back to the worker and wait for their yes first');
          if (recordId && recordId !== pending.recordId) return fail('INVALID', 'that is not the repair that was read back');
          delete state.pendingRepair;
          await transitionRecord(ctx, { recordId: pending.recordId, event: 'submit_repair', evidenceId: pending.evidenceId });
          state.recordId = pending.recordId;
          return { ok: true, status: 'repair submitted; the supervisor will check it', door: pending.door };
        }

        // Already read back in an earlier turn, and no new photo: the worker is answering it.
        if (pending && !sc.repairAsked && !photo && (!recordId || recordId === pending.recordId)) {
          return fail('INVALID', 'this repair was already read back. If the worker said yes, call submit_repair again now with confirmed: true. If they said no, do nothing and say it is not submitted.');
        }

        // Which repair: the one named, the one read back before, or the only one here.
        let id = recordId ?? pending?.recordId;
        let door: string | null = pending?.door ?? null;
        const r = await getMyTasks(ctx, { projectId, locationId: state.location?.id });
        const work = r.actions as Array<{ record_id: string; asset_tag: string | null }>;
        if (!id) {
          const here = state.asset ? work.filter((w) => w.asset_tag === state.asset!.tag) : work;
          if (here.length !== 1) {
            return fail(here.length ? 'AMBIGUOUS' : 'NOT_FOUND', `${here.length} open repairs for this worker here`,
              here.length ? 'Which door or item is the repair on?' : undefined);
          }
          id = here[0].record_id;
        }
        const mine = work.find((w) => w.record_id === id);
        if (!mine && !pending) return fail('NOT_ALLOWED', 'this repair is not assigned to this worker');
        door = mine?.asset_tag ?? door;
        const evidenceId = photo?.evidenceId ?? (pending?.recordId === id ? pending.evidenceId : undefined);
        if (!evidenceId) return fail('MISSING_FIELDS', 'a photo of the finished repair is needed', 'Take a photo of the finished repair.');
        state.pendingRepair = { recordId: id, evidenceId, door };
        sc.repairAsked = true;
        return { ok: true, needsConfirmation: true, askFirst: `Mark the repair on ${door ?? 'this item'} as done, with this photo?` };
      }),
    }),

    check_area: tool({
      description: 'Only when the worker asks ("check this area", "any hazards here?", or "check" after you asked about their photo): look at their photo (this turn\'s, or the one they just sent) for possible safety hazards. Returns up to 3 to read out, then ask "Should I report it?". Nothing found never means safe.',
      inputSchema: z.object({}),
      execute: guarded(t, 'check_area', async () => {
        // This turn's photo, or the one from the reply before ("Check or record?" -> "check").
        const photo = t.attachments.find((a) => a.kind === 'photo') ?? (state.lastPhoto ? { evidenceId: state.lastPhoto.evidenceId } : undefined);
        if (!photo) return fail('MISSING_FIELDS', 'no recent photo', 'Take a photo of the area and say check it.');
        const sc = scratchOf(t);
        // This photo is for the check: it does not start a draft by itself.
        sc.captured = [...new Set([...(sc.captured ?? []), photo.evidenceId])];
        state.evidenceIds = (state.evidenceIds ?? []).filter((id) => id !== photo.evidenceId);
        const models = hazardModels();
        if (!models.standard && !models.fast) return fail('CONFLICT', 'hazard checks are not turned on for this project', undefined);
        // The standard model, unless it is the same as the fast one (then the fast check is reused, not repeated).
        const same = models.fast && models.standard && models.fast.name === models.standard.name && models.fast.version === models.standard.version;
        const out = await checkPhoto(ctx, { evidenceId: photo.evidenceId, level: models.standard && !same ? 'standard' : 'fast', escalate: false }, models);
        if (out.check?.status !== 'done') return fail('CONFLICT', 'the hazard check did not work this time; the photo is saved', undefined);
        const top = [...out.suggestions].sort((a, b) => (riskAbove(a.risk_level, b.risk_level) ? -1 : riskAbove(b.risk_level, a.risk_level) ? 1 : 0)).slice(0, 3);
        if (!top.length) {
          delete state.pendingHazards;
          return { ok: true, found: 0, say: "I didn't spot a hazard in this photo. That does not mean it is safe: trust your own check." };
        }
        state.pendingHazards = { evidenceId: photo.evidenceId, items: top.map((h) => ({ suggestionId: h.id, hazardType: h.hazard_type, risk: h.risk_level, reason: h.reason })) };
        sc.hazardsAsked = true;
        return {
          ok: true, found: top.length,
          hazards: top.map((h, i) => ({ n: i + 1, hazard: hazardLabel(h.hazard_type), risk: h.risk_level, sure: h.certainty, what: h.reason })),
          askFirst: top.length === 1 ? 'Should I report it?' : 'Should I report them? You can say which.',
          rule: 'Read them in this order with their numbers ("1. ...", "2. ..."), so the worker can choose by number. Say "possible" (or "likely" when sure is likely). Never say the area is safe.',
        };
      }),
    }),

    report_hazard: tool({
      description: 'The worker said yes, in their reply after check_area, to reporting hazards you read out. Each one becomes a safety observation draft with the photo. Leave numbers out to report all of them; otherwise list the ones the worker chose, for example [1, 3]. The ones not chosen are not reported.',
      inputSchema: z.object({ numbers: z.array(z.number().int().min(1).max(3)).max(3).optional().describe('Which ones the worker chose (1, 2, 3); leave out for all') }),
      execute: guarded(t, 'report_hazard', async ({ numbers }: { numbers?: number[] }) => {
        const p = state.pendingHazards;
        if (!p || (scratchOf(t).hazardsAsked && p.accepted === undefined)) return fail('INVALID', 'read the hazards out with check_area and wait for the worker\'s yes first');
        const which = [...new Set(numbers?.length ? numbers : (p.accepted ?? []))].sort();
        const bad = which.find((w) => !p.items[w - 1]);
        if (bad) return fail('INVALID', `there is no hazard number ${bad}; there are ${p.items.length}`);
        if (!state.location) {
          // Keep the yes: the hazards are saved as soon as the room is confirmed (confirm_location or a QR scan).
          state.pendingHazards = { ...p, accepted: which, turnsLeft: 4 };
          return fail('MISSING_FIELDS', 'no confirmed room yet. The worker\'s yes is kept: the hazards are saved as soon as the room is confirmed', 'Which room is this?');
        }
        return fileHazards(t, which);
      }),
    }),

    dismiss_hazard: tool({
      description: 'The worker said no to a hazard you read out or asked about (not a hazard, already handled...). Leave n out for all of them. "Later" or "not now": later: true (it waits for the supervisor).',
      inputSchema: z.object({
        n: z.number().int().min(1).max(3).optional(), reason: z.string().optional().describe('Their reason, in a few words'),
        later: z.boolean().optional().describe('true when the worker said later or not now'),
      }),
      execute: guarded(t, 'dismiss_hazard', async ({ n, reason, later }: { n?: number; reason?: string; later?: boolean }) => {
        const p = state.pendingHazards;
        if (!p || scratchOf(t).hazardsAsked) return fail('INVALID', 'there is no hazard waiting for an answer');
        delete state.pendingHazards;
        if (later) return { ok: true, say: 'OK, not now. It stays in the list for your supervisor.' };
        const chosen = n ? p.items.slice(n - 1, n) : p.items;
        let kept = 0;
        for (const h of chosen) if ((await crewSaysNo(ctx, { suggestionId: h.suggestionId, reason })).kept) kept++;
        return { ok: true, ...(kept ? { say: 'OK, not reported. Because it may be high risk, your supervisor will still take a look.' } : { say: 'OK, not reported.' }) };
      }),
    }),

    set_watch_mode: tool({
      description: 'The worker asks to turn Watch mode (the safety watch) on or off ("watch mode on", "stop watching"). While it is on, Safi also mentions a possible hazard she sees in their photos.',
      inputSchema: z.object({ on: z.boolean() }),
      execute: guarded(t, 'set_watch_mode', async ({ on }: { on: boolean }) => {
        const w = await setMyWatchMode(ctx, { projectId, on });
        if (!w.on) { delete state.watchQueued; if (state.pendingHazards?.watch) delete state.pendingHazards; }
        return {
          ok: true, on: w.on,
          say: w.on
            ? "Safety watch is on. After your photos, I'll tell you if I see a possible hazard. I can miss things, so keep doing your own checks."
            : 'Safety watch is off.',
        };
      }),
    }),

    next_offline_capture: tool({
      description: 'The worker wants to go through the photos and notes they took with no signal ("go through my offline items", "next one"). Opens the next one: its photo and words become this turn\'s capture. skip: true leaves the current one for the supervisor and opens the next.',
      inputSchema: z.object({ skip: z.boolean().optional() }),
      execute: guarded(t, 'next_offline_capture', async ({ skip }: { skip?: boolean }) => {
        if (skip && state.offlineCapture) state.offlineSkipped = [...(state.offlineSkipped ?? []), state.offlineCapture.id];
        const waiting = (await waitingCaptures(ctx.db, projectId, ctx.userId)).filter((c) => !(state.offlineSkipped ?? []).includes(c.id));
        const c = waiting[0];
        if (!c) {
          delete state.offlineCapture;
          return { ok: true, left: 0, say: skip ? 'OK, I left it for your supervisor. There are no more offline items.' : 'There are no offline items waiting.' };
        }
        // A new subject: what was open before is not mixed in.
        delete state.recordId; delete state.pendingLocation; delete state.pendingHazards; delete state.watchQueued; delete state.lastPhoto;
        state.evidenceIds = [];
        // The room is the one chosen on the phone at the time, never the room the worker is in now.
        if (c.location_id) {
          const path = (await locationPaths(ctx.db, [c.location_id])).get(c.location_id);
          state.location = { id: c.location_id, name: c.location_name ?? 'that room', path: path ?? c.location_name ?? '', source: c.location_source ?? 'voice_confirmed' };
          if (c.asset_id) state.asset = { id: c.asset_id, tag: c.asset_tag ?? '', type: c.asset_type ?? '' }; else delete state.asset;
        } else {
          delete state.location; delete state.asset;
        }
        // Its photo and voice note are this turn's capture (they were saved when they arrived).
        t.attachments.splice(0, t.attachments.length,
          ...(c.photo_evidence_id ? [{ evidenceId: c.photo_evidence_id, kind: 'photo' as const }] : []),
          ...(c.voice_evidence_id ? [{ evidenceId: c.voice_evidence_id, kind: 'voice_note' as const }] : []));
        t.text = '';
        const sc = scratchOf(t);
        delete sc.captured;
        const saved = await captureTurn(t);
        if (!saved.ok) return saved;
        const taken = await localTime(ctx.db, projectId, c.captured_at);
        state.offlineCapture = { id: c.id, taken };
        return {
          ok: true, taken, photo: !!c.photo_evidence_id,
          said: c.transcript?.trim() || (c.voice_evidence_id ? '(the voice note could not be turned into text)' : '(no words, photo only)'),
          room: c.location_id ? `${c.location_name}${c.asset_tag ? `, ${c.asset_tag}` : ''}` : null,
          left: waiting.length - 1,
          next: c.location_id
            ? 'Tell the worker in one short sentence when it was taken and what they said, then make the draft with draft_record (the photo and words are already saved; do not call capture_evidence).'
            : 'Tell the worker in one short sentence when it was taken and what they said, then ask which room it was taken in. Never use the room they are in now. When they answer, find_location and confirm_location, then draft_record.',
        };
      }),
    }),

    send_requested_photo: tool({
      description: "Send this turn's photo to answer a photo request the worker got (from get_my_tasks).",
      inputSchema: z.object({ recordId: z.string().optional().describe('From get_my_tasks photoRequests; leave out if there is only one') }),
      execute: guarded(t, 'send_requested_photo', async ({ recordId }: { recordId?: string }) => {
        const photo = t.attachments.find((a) => a.kind === 'photo');
        if (!photo) return fail('INVALID', 'no photo in this turn', 'Take the photo and say send it.');
        let id = recordId;
        if (!id) {
          const r = await getMyTasks(ctx, { projectId, locationId: state.location?.id });
          const reqs = r.evidenceRequests as Array<{ record_id: string }>;
          if (reqs.length !== 1) return fail(reqs.length ? 'AMBIGUOUS' : 'NOT_FOUND', `${reqs.length} photo requests`, reqs.length ? 'Which door or item is this photo for?' : undefined);
          id = reqs[0].record_id;
        }
        await transitionRecord(ctx, { recordId: id, event: 'evidence_added', evidenceId: photo.evidenceId });
        state.recordId = id;
        return { ok: true, status: 'back in review' };
      }),
    }),
  };
}

/** What is on a record, so the reply never says a photo is missing when it is not. */
async function evidenceSummary(ctx: Ctx, recordId: string) {
  const { evidence } = await getRecord(ctx, { recordId });
  const n = (kind: string) => (evidence as Array<{ kind: string }>).filter((e) => e.kind === kind).length;
  return { photos: n('photo'), voiceNotes: n('voice_note') };
}

/** What the model needs to go on with a checklist. */
function nextOf(run: RunView) {
  return run.next
    ? { progress: `${run.progress.done} of ${run.progress.total} done`, next: { step: run.next.n, of: run.progress.total, ask: run.next.ask } }
    : { progress: 'complete', summary: `${run.title} complete: ${run.steps.filter((s) => s.result === 'pass').length} passed, ${run.fails} failed, ${run.steps.filter((s) => s.result === 'na').length} not applicable.` };
}

/** Collects this turn's photo and voice note (saved by the phone), or saves typed words as a note. Once per turn. */
async function captureTurn(t: AgentToolsContext, note?: string): Promise<Ok | Fail> {
  const { ctx, projectId, state } = t;
  const sc = scratchOf(t);
  if (sc.captured) return { ok: true, saved: sc.captured.length, note: 'already saved this turn' };
  const ids: string[] = [];
  // The phone saved these before this turn: check they are this person's, in this project.
  for (const a of t.attachments) {
    const e = await withActor(ctx.db, actorOf(ctx), (tx) =>
      one<{ project_id: string; captured_by: string }>(tx, 'select project_id, captured_by from evidence where id = $1', [a.evidenceId]));
    if (!e || e.project_id !== projectId || e.captured_by !== ctx.userId) return fail('NOT_FOUND', 'attached evidence not found');
    ids.push(a.evidenceId);
  }
  const words = (note ?? t.text).trim();
  if (!t.attachments.some((a) => a.kind === 'voice_note') && words) {
    // Typed (text mode): keep the words as a note, like a voice note's transcript.
    const { evidence } = await createEvidence(ctx, {
      // With a photo, the same photo and words are the same note (a retried turn). Without one,
      // the same words may be a new note on another record.
      clientId: t.attachments.length
        ? stableId('note', ctx.userId, words, ...t.attachments.map((a) => a.evidenceId))
        : stableId('note', ctx.userId, words, String(state.recordId ?? ''), String(state.asset?.id ?? '')),
      projectId, kind: 'voice_note', transcript: words,
      locationId: state.location?.id, assetId: state.asset?.id,
    });
    ids.push((evidence as { id: string }).id);
  }
  if (!ids.length) return fail('INVALID', 'nothing to capture', 'What do you want me to note?');
  sc.captured = ids;
  state.evidenceIds = [...new Set([...(state.evidenceIds ?? []), ...ids])];
  return { ok: true, saved: ids.length, photos: t.attachments.filter((a) => a.kind === 'photo').length };
}

/** The workflow's own question for the first missing field ("Which door is this?"). */
async function missingPrompts(ctx: Ctx, recordId: string, missing: string[]): Promise<string[]> {
  if (!missing.length) return [];
  const def = await withActor(ctx.db, actorOf(ctx), (tx) =>
    one<{ definition: { missing_field_prompts?: Record<string, string> } }>(tx,
      'select w.definition from records r join workflow_definitions w on w.id = r.workflow_definition_id where r.id = $1', [recordId]));
  return missing.map((f) => def?.definition.missing_field_prompts?.[f] ?? `Please add the ${f}.`);
}

/**
 * When a worker reports a safety hazard with a photo: if the AI sees the same kind of
 * hazard at a higher risk than the worker said, Safi asks once. Never changes anything.
 */
async function secondOpinion(t: AgentToolsContext, evidenceIds: string[], fields?: Record<string, string | number>): Promise<string | undefined> {
  const type = typeof fields?.hazard_type === 'string' ? fields.hazard_type : undefined;
  const risk = typeof fields?.risk_level === 'string' ? fields.risk_level : undefined;
  if (!type || !risk) return undefined;
  const photos = await t.ctx.db.query<{ id: string }>(`select id from evidence where id = any(string_to_array($1, ',')::uuid[]) and kind = 'photo'`, [evidenceIds.join(',') || '00000000-0000-0000-0000-000000000000']);
  for (const p of photos) {
    const seen = await quickHazards(t.ctx, p.id);
    const higher = seen?.filter((h) => h.hazard_type === type && riskAbove(h.risk_level, risk)).sort((a, b) => (riskAbove(a.risk_level, b.risk_level) ? -1 : 1))[0];
    if (higher) return `It looks like it may be ${higher.risk_level} risk: ${higher.reason}. Change it to ${higher.risk_level}? (Ask once. Change it with update_record only if the worker says yes.)`;
  }
  return undefined;
}

/** Saves the hazards the worker said yes to (all, or the numbers in `which`) as safety observation drafts. */
async function fileHazards(t: AgentToolsContext, which: number[] = []) {
  const { ctx, state } = t;
  const p = state.pendingHazards!;
  const loc = state.location!;
  const chosen = which.length ? p.items.filter((_, i) => which.includes(i + 1)) : p.items;
  delete state.pendingHazards;
  const made: string[] = [];
  let missing: string[] = [];
  for (const h of chosen) {
    const out = await acceptSuggestionByCrew(ctx, { suggestionId: h.suggestionId, locationId: loc.id, assetId: state.asset?.id, locationSource: loc.source });
    made.push(out.recordId);
    missing = out.missingFields;
  }
  state.recordId = made.at(-1);
  // Those not chosen: the worker did not want them reported.
  for (const h of p.items.filter((x) => !chosen.includes(x))) await crewSaysNo(ctx, { suggestionId: h.suggestionId, reason: 'not chosen' });
  return { ok: true as const, drafts: made.length, missing, next: made.length > 1 ? 'Each draft goes to review with submit_for_review.' : 'Send it for review with submit_for_review.' };
}
