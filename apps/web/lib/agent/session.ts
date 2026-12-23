import type { ModelMessage } from 'ai';
import { one, withActor, type Queryable } from '../db';
import { actorOf, type Ctx } from '../context';

/** What the agent knows between turns. Set only by tools (never by the model directly). */
export interface AgentState {
  /** The confirmed room. Never guessed: set by confirm_location or a QR scan. */
  location?: { id: string; name: string; path: string; source: 'voice_confirmed' | 'qr_scanned' };
  /** A room the agent found and asked the worker to confirm. */
  pendingLocation?: { id: string; name: string; path: string };
  /** The door or piece of equipment being worked on (always inside the active room). */
  asset?: { id: string; tag: string; type: string };
  /** The record being worked on in this conversation. */
  recordId?: string;
  /** Evidence saved by capture_evidence and not yet on a record. */
  evidenceIds?: string[];
  /** The checklist being worked through. */
  checklistRunId?: string;
  /** Draft made from a failed checklist step that still needs its photo. */
  checklistPhotoFor?: string;
  /** A repair the worker said is done, read back and waiting for their yes. */
  pendingRepair?: { recordId: string; evidenceId: string; door: string | null };
  /** Hazards Safi read out after "check this area", waiting for the worker's yes or no (next reply only). */
  pendingHazards?: {
    evidenceId: string;
    items: { suggestionId: string; hazardType: string; risk: string; reason: string }[];
    /** The worker already said yes (empty = all, or which ones, 1-based) but the room was not confirmed yet: saved as soon as it is. */
    accepted?: number[];
    /** Replies left to confirm the room before the yes is dropped. */
    turnsLeft?: number;
    /** Safi brought it up herself (Watch mode), after a photo. */
    watch?: boolean;
  };
  /** Watch mode: a possible hazard Safi saw while she was asking something else; she mentions it after (a few replies). */
  watchQueued?: { evidenceId: string; item: { suggestionId: string; hazardType: string; risk: string; reason: string }; turnsLeft: number };
  /** Offline and sync: the offline capture Safi is filing with the worker now. */
  offlineCapture?: { id: string; taken: string };
  /** Offline captures the worker said to skip in this conversation (they stay for the supervisor). */
  offlineSkipped?: string[];
  /** How many waiting offline captures Safi already told the worker about. */
  offlineTold?: number;
  /** The worker's latest photo, for a few replies: "check" in the reply after a photo still has it. */
  lastPhoto?: { evidenceId: string; turnsLeft: number };
  /** Watch mode: photos Safi already spoke about (at most one hazard per photo). */
  watchAsked?: string[];
  /** A checklist "pass" Safi questioned because the AI saw a possible hazard in its photo (next reply only). */
  pendingStepDoubt?: { runId: string; evidenceId: string; note?: string };
}

export interface AgentSession {
  id: string;
  project_id: string;
  user_id: string;
  state: AgentState;
  messages: ModelMessage[];
  turns: number;
  updated_at: string;
}

/** After this long without a turn, the next turn starts a new conversation (new visit). */
export const SESSION_IDLE_MINUTES = 180;
/** Older messages are dropped; the state keeps what matters. */
const MAX_MESSAGES = 40;

export async function loadSession(ctx: Ctx, projectId: string, opts: { fresh?: boolean } = {}): Promise<AgentSession> {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    if (!opts.fresh) {
      const s = await one<AgentSession>(tx,
        `select id, project_id, user_id, state, messages, turns, updated_at from agent_sessions
          where project_id = $1 and user_id = $2 and updated_at > now() - make_interval(mins => $3)
          order by updated_at desc limit 1`,
        [projectId, ctx.userId, SESSION_IDLE_MINUTES]);
      if (s) return s;
    }
    return newSession(tx, projectId, ctx.userId);
  });
}

async function newSession(tx: Queryable, projectId: string, userId: string): Promise<AgentSession> {
  const [s] = await tx.query<AgentSession>(
    `insert into agent_sessions (project_id, user_id) values ($1, $2)
     returning id, project_id, user_id, state, messages, turns, updated_at`, [projectId, userId]);
  return s;
}

export async function saveSession(ctx: Ctx, s: { id: string; state: AgentState; messages: ModelMessage[] }) {
  const messages = trimMessages(s.messages);
  await withActor(ctx.db, actorOf(ctx), (tx) =>
    tx.query(`update agent_sessions set state = $2::text::jsonb, messages = $3::text::jsonb, turns = turns + 1, updated_at = now() where id = $1`,
      [s.id, JSON.stringify(s.state), JSON.stringify(messages)]));
}

/** Keeps the last messages, cutting only where a user turn starts (tool calls stay with their results). */
export function trimMessages(messages: ModelMessage[]): ModelMessage[] {
  if (messages.length <= MAX_MESSAGES) return messages;
  let start = messages.length - MAX_MESSAGES;
  while (start < messages.length && messages[start].role !== 'user') start++;
  return messages.slice(start);
}

/** The confirmed room of the current conversation, if any (speech-to-text uses its door tags as hints). */
export async function activeLocationId(ctx: Ctx, projectId: string): Promise<string | undefined> {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const s = await one<{ location_id: string | null }>(tx,
      `select state->'location'->>'id' as location_id from agent_sessions
        where project_id = $1 and user_id = $2 and updated_at > now() - make_interval(mins => $3)
        order by updated_at desc limit 1`, [projectId, ctx.userId, SESSION_IDLE_MINUTES]);
    return s?.location_id ?? undefined;
  });
}
