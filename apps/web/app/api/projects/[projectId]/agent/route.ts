import { body, route } from '@/lib/http';
import { AgentBody } from '@/lib/schemas';
import { getTranscriber } from '@/lib/server';
import { agentRequest } from '@/lib/agent/turn';

/**
 * One conversation turn with the agent: { text } typed, or { voiceEvidenceId,
 * photoEvidenceId?, qrCode? } from the glasses. Returns
 * { sessionId, transcript?, message: { speak, display? }, state, toolCalls }.
 */
export const maxDuration = 60;
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  agentRequest(ctx, getTranscriber, { projectId, ...(await body(req, AgentBody)) }));
