import { body, route } from '@/lib/http';
import { TranscriptBody } from '@/lib/schemas';
import { setTranscript } from '@/lib/services/evidence';

/** Adds the Whisper transcript to a voice note, once. */
export const POST = route<{ id: string }>(async (req, ctx, { id }) =>
  setTranscript(ctx, { evidenceId: id, ...(await body(req, TranscriptBody)) }));
