import { z } from 'zod';
import { getSession } from '@/lib/session';
import { authenticate } from '@/lib/server';
import { AppError } from '@/lib/errors';
import { errorResponse } from '@/lib/http';
import { speakerFromEnv, MAX_SPEECH_CHARS } from '@/lib/voice/speech';

const Body = z.object({ text: z.string().min(1).max(MAX_SPEECH_CHARS * 2) });

/**
 * POST { text } -> audio/mpeg in Safi's voice. For the dashboard (signed-in cookie) and
 * the phone app (Authorization: Bearer). 503 when no voice service is set up: the
 * caller then uses the device's own voice.
 */
export async function POST(req: Request) {
  try {
    const ctx = (await getSession()) ?? (await authenticate(req));
    if (!ctx) throw new AppError('UNAUTHENTICATED', 'sign in first');
    const { text } = Body.parse(await req.json());
    const speaker = speakerFromEnv();
    if (!speaker) return Response.json({ error: { code: 'NOT_SET_UP', message: 'no voice service is set up' } }, { status: 503 });
    const { audio, contentType } = await speaker.speak(text);
    return new Response(audio, { headers: { 'content-type': contentType, 'cache-control': 'private, no-store', 'x-voice': speaker.name } });
  } catch (e) {
    return errorResponse(e);
  }
}
