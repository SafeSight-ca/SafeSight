import { isStepCount, ToolLoopAgent, type LanguageModel, type ModelMessage } from 'ai';
import type { Message } from '@safesight/tools';
import { one, withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { invalid } from '../errors';
import { findLocations } from '../services/places';
import { loadSession, saveSession, type AgentState } from './session';
import { situation } from './prompt';
import { agentTools, type ToolCallLog } from './tools';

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
    return { role, userName: p?.user_name ?? 'the worker', projectName: p?.project_name ?? '' };
  });

  const session = await loadSession(ctx, input.projectId, { fresh: input.newSession });
  const state: AgentState = structuredClone(session.state ?? {});

  // A scanned room code is a confirmation in itself (location_source qr_scanned).
  let scannedNow: string | undefined;
  if (input.qrCode) {
    const { matches } = await findLocations(ctx, { projectId: input.projectId, query: input.qrCode });
    const m = matches.find((x) => x.qr_code === input.qrCode);
    if (m) {
      if (state.location?.id !== m.id) delete state.asset;
      state.location = { id: m.id, name: m.name, path: m.path, source: 'qr_scanned' };
      delete state.pendingLocation;
      scannedNow = m.name;
    }
  }

  const log: ToolCallLog[] = [];
  const agent = new ToolLoopAgent({
    model: agentModel(),
    instructions: situation({ userName: who.userName, role: who.role, projectName: who.projectName, state, attachments, scannedNow, now: new Date() }),
    tools: agentTools({ ctx, projectId: input.projectId, state, attachments, text, log }),
    stopWhen: isStepCount(8),
  });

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

  await saveSession(ctx, { id: session.id, state, messages: degraded ? messages : [...messages, ...newMessages] });
  return { sessionId: session.id, message: toMessage(reply), state, toolCalls: log, ...(degraded ? { degraded } : {}) };
}

/** Speech always; display only when it fits a glance (about 40 characters). */
function toMessage(text: string): Message {
  const speak = text.replace(/[*_#`]/g, '').replace(/\s+/g, ' ').trim();
  const first = speak.split(/(?<=[.?!])\s/)[0];
  return first.length <= 40 ? { speak, display: first } : { speak };
}
