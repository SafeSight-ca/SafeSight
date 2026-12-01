import type { Ctx } from '../context';
import type { Transcriber } from '../voice/transcriber';
import { cleanTranscript } from '../voice/intent';
import { transcriptOf } from '../services/voice';
import { runAgentTurn, type AgentTurnResult } from './agent';
import { activeLocationId } from './session';

export interface AgentRequest {
  projectId: string;
  text?: string;
  voiceEvidenceId?: string;
  photoEvidenceId?: string;
  qrCode?: string;
  newSession?: boolean;
}

/**
 * The /agent endpoint: typed text, or the glasses' voice turn. The photo and the
 * voice note are saved before this runs (capture first), so nothing is lost if
 * speech-to-text or the model fails.
 */
export async function agentRequest(ctx: Ctx, transcriber: () => Transcriber, req: AgentRequest): Promise<AgentTurnResult & { transcript?: string }> {
  let transcript: string | undefined;
  let text = req.text ?? '';
  if (req.voiceEvidenceId) {
    transcript = await transcriptOf(ctx, transcriber(), {
      projectId: req.projectId, voiceEvidenceId: req.voiceEvidenceId, locationId: await activeLocationId(ctx, req.projectId),
    });
    text = cleanTranscript(transcript);
    if (!text && !req.photoEvidenceId && !req.qrCode) {
      return {
        sessionId: '', transcript, toolCalls: [], state: {},
        message: { speak: "Sorry, I didn't catch that. Please say it again.", display: 'Say it again' },
      };
    }
  }
  const attachments = [
    ...(req.photoEvidenceId ? [{ evidenceId: req.photoEvidenceId, kind: 'photo' as const }] : []),
    ...(req.voiceEvidenceId ? [{ evidenceId: req.voiceEvidenceId, kind: 'voice_note' as const }] : []),
  ];
  const result = await runAgentTurn(ctx, { projectId: req.projectId, text, attachments, qrCode: req.qrCode, newSession: req.newSession });
  return { ...result, ...(transcript !== undefined ? { transcript } : {}) };
}
