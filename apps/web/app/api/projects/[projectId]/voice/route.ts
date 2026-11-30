import { body, route } from '@/lib/http';
import { VoiceBody } from '@/lib/schemas';
import { getTranscriber } from '@/lib/server';
import { handleVoice } from '@/lib/services/voice';

/**
 * One voice turn from the glasses: transcribe the saved voice note, then
 * capture (create the draft), ask (open items / my tasks) or answer (fill the
 * missing field). Returns { transcript, intent, message: { speak, display } }.
 */
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  handleVoice(ctx, getTranscriber(), { projectId, ...(await body(req, VoiceBody)) }));
