import { isStepCount, ToolLoopAgent, type LanguageModel, type ModelMessage } from 'ai';
import type { Message } from '@safesight/tools';
import { one, withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { invalid } from '../errors';
import { findLocations, locationPaths } from '../services/places';
import { loadSession, saveSession, type AgentState } from './session';
import { situation, type RecordType, type Situation } from './prompt';
import { getRun } from '../services/checklists';
import type { WorkflowDefinition } from '../workflow';
import { agentTools, type ToolCallLog } from './tools';
import { quickHazards } from '../services/hazards';
import { watchPick, watchStatus, type WatchStatus } from '../services/watch-mode';
import { HAZARD_TYPES } from '../hazards/findings';
import { waitingCaptures } from '../services/offline';

/** Haiku: fast enough for voice (about 2 s a turn) and 20x cheaper than Sonnet. Switch with AGENT_MODEL (an AI Gateway id). */
export const DEFAULT_AGENT_MODEL = 'anthropic/claude-haiku-5.5';
let modelOverride: LanguageModel | undefined;
export function setAgentModelForTests(m: LanguageModel | undefined) { modelOverride = m; }
const agentModel = (): LanguageModel => modelOverride ?? process.env.AGENT_MODEL ?? DEFAULT_AGENT_MODEL;

export interface AgentTurnInput {
  projectId: string;
  /** What the worker typed or said (the voice note's transcript). */
  text: string;
  /** Saved by the phone before this turn (capture first). */
  attachments?: { evidenceId: string; kind: 'photo' | 'voice_note' }[];
  /** A QR code scanned this turn: it confirms the room without a question. */
  qrCode?: string;
  /** Start a new conversation (new visit). */
  newSession?: boolean;
}

export interface AgentTurnResult {
  sessionId: string;
  message: Message;
  state: AgentState;
  toolCalls: ToolCallLog[];
  /** The model failed: the evidence is still saved, the reply says so. */
  degraded?: boolean;
  /** Watch mode is on for this person (after this turn): the phone shows "Safety watch: On". Left out when the turn did not run. */
  watch?: boolean;
}

/**
 * One turn of the conversation. The person's own identity, acting as the AI:
 * every change is marked as the agent's in History, and the backend refuses
 * events the workflow does not allow the agent to run.
 */
export async function runAgentTurn(userCtx: Ctx, input: AgentTurnInput): Promise<AgentTurnResult> {
  const text = input.text.trim();
  const attachments = input.attachments ?? [];
  if (!text && !attachments.length && !input.qrCode) throw invalid('say or type something');
  const ctx: Ctx = { ...userCtx, actorType: 'ai' };

  const who = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const p = await one<{ user_name: string | null; project_name: string }>(tx,
      'select (select name from profiles where id = $2) as user_name, name as project_name from projects where id = $1', [input.projectId, ctx.userId]);
    // The record types of this project, from the workflow files (latest version of each).
    const defs = await tx.query<{ definition: WorkflowDefinition }>(
      `select distinct on (workflow_type) definition from workflow_definitions where project_id = $1 order by workflow_type, version desc`, [input.projectId]);
    const recordTypes: RecordType[] = defs.map(({ definition: d }) => ({
      type: d.workflow, title: d.title, description: d.description, required: d.required_fields,
      fields: Object.fromEntries(Object.entries(d.fields ?? {}).map(([k, f]) => [k, { label: f.label, type: f.type, options: f.options }])),
    }));
    const watch = await watchStatus(tx, input.projectId, ctx.userId);
    const offline = await waitingCaptures(tx, input.projectId, ctx.userId);
    return { role, userName: p?.user_name ?? 'the worker', projectName: p?.project_name ?? '', recordTypes, watch, offline };
  });

  const session = await loadSession(ctx, input.projectId, { fresh: input.newSession });
  const state: AgentState = structuredClone(session.state ?? {});

  // A scanned code is a confirmation in itself (location_source qr_scanned): a room's code
  // sets the room; a code on a door or other asset sets its room and the asset.
  let scannedNow: string | undefined;
  if (input.qrCode) {
    const code = input.qrCode.trim();
    const asset = await scannedAsset(ctx, input.projectId, code);
    const room = asset ? null : (await findLocations(ctx, { projectId: input.projectId, query: code })).matches.find((x) => x.qr_code === code);
    const m = asset?.location ?? room;
    if (m) {
      if (state.location?.id !== m.id) delete state.asset;
      state.location = { id: m.id, name: m.name, path: m.path, source: 'qr_scanned' };
      delete state.pendingLocation;
      scannedNow = m.name;
    }
    if (asset) {
      state.asset = { id: asset.id, tag: asset.tag, type: asset.type };
      scannedNow = `${asset.tag} (${asset.type}) in ${asset.location.name}`;
    }
  }

  // Offline captures: the one being filed is done once it is on a record (or dismissed).
  if (state.offlineCapture && !who.offline.some((c) => c.id === state.offlineCapture!.id)) delete state.offlineCapture;
  const offlineWaiting = who.offline.filter((c) => !(state.offlineSkipped ?? []).includes(c.id)).length;
  const offline = { waiting: offlineWaiting, current: state.offlineCapture, tell: !state.offlineCapture && offlineWaiting > (state.offlineTold ?? 0) };
  state.offlineTold = offlineWaiting;

  // The checklist in progress, so the model asks the right next step.
  let checklist: Situation['checklist'];
  if (state.checklistRunId) {
    const run = await getRun(ctx, { runId: state.checklistRunId }).catch(() => null);
    if (run) checklist = { title: run.title, assetTag: run.assetTag, status: run.status, done: run.progress.done, total: run.progress.total, next: run.next ? { n: run.next.n, ask: run.next.ask } : null, photoWanted: !!state.checklistPhotoFor };
    else delete state.checklistRunId;
  }

  // A repair read back last turn waits for this one reply only; it is never confirmed later.
  const repairAskedBefore = state.pendingRepair;
  // The same for hazards read out after "check this area", and a questioned checklist pass.
  const hazardsAskedBefore = state.pendingHazards;
  const doubtAskedBefore = state.pendingStepDoubt;

  const log: ToolCallLog[] = [];
  const agent = new ToolLoopAgent({
    model: agentModel(),
    instructions: situation({ recordTypes: who.recordTypes, userName: who.userName, role: who.role, projectName: who.projectName, state, attachments, scannedNow, checklist, watch: who.watch, offline, now: new Date() }),
    tools: agentTools({ ctx, projectId: input.projectId, state, attachments, text, log, recordTypes: who.recordTypes.map((r) => r.type) }),
    stopWhen: isStepCount(8),
  });

  // Watch mode: the quick look at this turn's photo runs while Safi thinks, so it adds no waiting.
  const photo = attachments.find((a) => a.kind === 'photo');
  // The latest photo stays at hand for two more replies ("Check or record?" -> "check").
  if (photo) state.lastPhoto = { evidenceId: photo.evidenceId, turnsLeft: 3 };
  const lastPhotoBefore = state.lastPhoto;
  const watchLook = who.watch.on && photo && !(state.watchAsked ?? []).includes(photo.evidenceId)
    ? quickHazards(ctx, photo.evidenceId).catch(() => null) : null;

  const userMessage: ModelMessage = { role: 'user', content: text || (scannedNow ? `(scanned the QR code of ${scannedNow})` : '(sent a photo without words)') };
  const messages = [...(session.messages ?? []), userMessage];
  let reply: string;
  let newMessages: ModelMessage[] = [];
  let degraded = false;
  try {
    const result = await agent.generate({ messages });
    reply = result.text.trim();
    newMessages = result.response.messages as ModelMessage[];
  } catch (e) {
    console.error('agent model failed:', e instanceof Error ? e.message : e);
    degraded = true;
    reply = attachments.length || log.some((l) => l.ok)
      ? 'I saved it, but I cannot think right now. Try again in a minute.'
      : 'Sorry, I cannot answer right now. Try again in a minute.';
  }
  if (!reply) reply = 'Done.';
  if (repairAskedBefore && state.pendingRepair === repairAskedBefore) delete state.pendingRepair;
  if (hazardsAskedBefore && state.pendingHazards === hazardsAskedBefore) {
    // A yes waiting for the room lives a few replies (the room question and its answer); an unanswered read-out, one.
    const p = state.pendingHazards;
    if (p.accepted !== undefined && (p.turnsLeft ?? 0) > 1) state.pendingHazards = { ...p, turnsLeft: (p.turnsLeft ?? 0) - 1 };
    else delete state.pendingHazards;
  }
  if (doubtAskedBefore && state.pendingStepDoubt === doubtAskedBefore) delete state.pendingStepDoubt;

  if (state.lastPhoto && state.lastPhoto === lastPhotoBefore) {
    const left = state.lastPhoto.turnsLeft - 1;
    if (left > 0) state.lastPhoto = { ...state.lastPhoto, turnsLeft: left }; else delete state.lastPhoto;
  }

  let watch: WatchStatus = who.watch;
  if (log.some((l) => l.tool === 'set_watch_mode' && l.ok)) watch = await watchStatus(ctx.db, input.projectId, ctx.userId);
  const added = await watchNote({ ctx, projectId: input.projectId, state, watch, photo, look: watchLook, log, reply, degraded });
  if (added) reply = `${reply} ${added}`;

  await saveSession(ctx, { id: session.id, state, messages: degraded ? messages : [...messages, ...newMessages] });
  return { sessionId: session.id, message: toMessage(reply), state, toolCalls: log, watch: watch.on, ...(degraded ? { degraded } : {}) };
}

/** Speech always; display only when it fits a glance (about 40 characters). */
function toMessage(text: string): Message {
  const speak = text.replace(/[*_#`]/g, '').replace(/\s+/g, ' ').trim();
  const first = speak.split(/(?<=[.?!])\s/)[0];
  return first.length <= 40 ? { speak, display: first } : { speak };
}

/** The asset with this QR code, and its room. */
async function scannedAsset(ctx: Ctx, projectId: string, code: string) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const a = await one<{ id: string; tag: string; type: string; location_id: string; name: string }>(tx,
      `select a.id, a.tag, a.type, a.location_id, l.name from assets a join locations l on l.id = a.location_id where a.project_id = $1 and a.qr_code = $2`, [projectId, code]);
    if (!a) return null;
    const paths = await locationPaths(tx, [a.location_id]);
    return { id: a.id, tag: a.tag, type: a.type, location: { id: a.location_id, name: a.name, path: paths.get(a.location_id) ?? a.name } };
  });
}

/**
 * Watch mode, after Safi's reply: at most one possible hazard from this turn's photo,
 * as a question the worker answers next ("Should I report it?"). When Safi is already
 * asking something, it waits for a calm moment (a few replies). Returns the words to add.
 */
async function watchNote(a: {
  ctx: Ctx; projectId: string; state: AgentState; watch: WatchStatus; photo?: { evidenceId: string };
  look: Promise<Awaited<ReturnType<typeof quickHazards>>> | null; log: ToolCallLog[]; reply: string; degraded: boolean;
}): Promise<string | undefined> {
  const { state } = a;
  if (!a.watch.on) { delete state.watchQueued; return undefined; }
  // The worker asked for a check this turn: that answer stands alone (it reads the photo's hazards itself).
  if (a.log.some((l) => l.tool === 'check_area')) {
    if (a.photo) state.watchAsked = [...(state.watchAsked ?? []), a.photo.evidenceId].slice(-20);
    delete state.watchQueued;
    return undefined;
  }
  type Item = NonNullable<AgentState['watchQueued']>['item'];
  let fresh: { evidenceId: string; item: Item } | undefined;
  const found = a.look ? await a.look : null;
  // "Check this area" already read this photo's hazards out: nothing to add.
  if (found && a.photo) {
    // The hazard the worker is reporting themselves is not mentioned again (the second opinion covers it).
    const skipTypes = a.log.filter((l) => l.tool === 'draft_record' || l.tool === 'update_record')
      .map((l) => (l.input as { fields?: { hazard_type?: unknown } } | undefined)?.fields?.hazard_type).filter((x): x is string => typeof x === 'string');
    const pick = await watchPick(a.ctx, { projectId: a.projectId, found, skipTypes });
    if (pick) fresh = { evidenceId: a.photo.evidenceId, item: { suggestionId: pick.id, hazardType: pick.hazard_type, risk: pick.risk_level, reason: pick.reason } };
    state.watchAsked = [...(state.watchAsked ?? []), a.photo.evidenceId].slice(-20);
  }
  const candidate = fresh ?? state.watchQueued;
  if (!candidate) return undefined;
  const busy = a.degraded || !!(state.pendingHazards || state.pendingRepair || state.pendingStepDoubt || state.pendingLocation) || /\?["'”’)]*\s*$/.test(a.reply);
  if (busy) {
    if (fresh) state.watchQueued = { ...fresh, turnsLeft: 3 };
    else if (state.watchQueued) {
      const left = state.watchQueued.turnsLeft - 1;
      if (left > 0) state.watchQueued = { ...state.watchQueued, turnsLeft: left }; else delete state.watchQueued;
    }
    return undefined;
  }
  delete state.watchQueued;
  // Still waiting for a decision? (A supervisor may have decided it meanwhile.)
  const [s] = await a.ctx.db.query<{ status: string }>('select status from hazard_suggestions where id = $1', [candidate.item.suggestionId]);
  if (s?.status !== 'new') return undefined;
  state.pendingHazards = { evidenceId: candidate.evidenceId, items: [candidate.item], watch: true };
  const what = candidate.item.reason.trim().replace(/[.!]+$/, '');
  const label = lowerFirst((HAZARD_TYPES as Record<string, string>)[candidate.item.hazardType] ?? candidate.item.hazardType);
  return `Also, in your photo I see a possible ${label} hazard: ${lowerFirst(what)}. Should I report it?`;
}

/** "Open edge" -> "open edge", "A heavy pipe" -> "a heavy pipe", but "PPE missing" stays. */
function lowerFirst(s: string) {
  return /^([A-Z][a-z]|[AI]\s)/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}
