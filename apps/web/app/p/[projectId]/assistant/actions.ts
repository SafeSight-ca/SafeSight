'use server';

import { randomUUID } from 'node:crypto';
import { AppError } from '@/lib/errors';
import { getSession } from '@/lib/session';
import { getTranscriber } from '@/lib/server';
import { agentRequest } from '@/lib/agent/turn';
import { createEvidence, createUploadUrl } from '@/lib/services/evidence';
import type { AgentState } from '@/lib/agent/session';

type Result<T> = ({ ok: true } & T) | { ok: false; message: string };

async function guard<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (e) {
    if (e instanceof AppError) return { ok: false, message: e.message };
    console.error('assistant action failed', e);
    return { ok: false, message: 'Something went wrong. Try again.' };
  }
}

const session = async () => {
  const ctx = await getSession();
  if (!ctx) throw new AppError('UNAUTHENTICATED', 'your session ended, sign in again');
  return ctx;
};

/** Step 1 of a photo or voice note from the browser: where to PUT the file (capture first). */
export async function prepareUpload(projectId: string, contentType: string) {
  return guard(async () => {
    const ctx = await session();
    const clientId = randomUUID();
    const { fileRef, uploadUrl } = await createUploadUrl(ctx, { projectId, clientId, contentType });
    return { clientId, fileRef, uploadUrl };
  });
}

/** Step 2: the file is stored; save it as evidence before the agent sees it. */
export async function saveEvidence(input: { projectId: string; clientId: string; fileRef: string; contentType: string; kind: 'photo' | 'voice_note' }) {
  return guard(async () => {
    const ctx = await session();
    const { evidence } = await createEvidence(ctx, { ...input, capturedAt: new Date().toISOString() });
    return { evidenceId: (evidence as { id: string }).id };
  });
}

export interface TurnOut {
  speak: string;
  transcript?: string;
  tools: { tool: string; ok: boolean; code?: string }[];
  state: AgentState;
  degraded?: boolean;
}

/** One conversation turn, the same as the glasses' /agent call (same rules, same memory). */
export async function sendTurn(input: { projectId: string; text?: string; photoEvidenceId?: string; voiceEvidenceId?: string; qrCode?: string; newSession?: boolean }) {
  return guard<TurnOut>(async () => {
    const ctx = await session();
    const out = await agentRequest(ctx, getTranscriber, input);
    return {
      speak: out.message.speak,
      ...(out.transcript !== undefined ? { transcript: out.transcript } : {}),
      tools: out.toolCalls.map((c) => ({ tool: c.tool, ok: c.ok, ...(c.code ? { code: c.code } : {}) })),
      state: out.state,
      ...(out.degraded ? { degraded: true } : {}),
    };
  });
}
