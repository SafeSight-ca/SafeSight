import { AppError } from '../errors';

/**
 * Text to speech for Safi's replies, on the server so keys stay private.
 *
 * - Fish Audio, with Safi's own voice (the "Avery" voice used in the YouTube videos),
 *   when FISH_API_KEY and SAFI_VOICE_ID are set. SAFI_VOICE_ID is the voice's id from
 *   its fish.audio address (fish.audio/m/<id>).
 * - Otherwise OpenAI gpt-4o-mini-tts with a calm, friendly delivery (uses the
 *   OPENAI_API_KEY already set for speech-to-text). OpenAI plans to retire this model
 *   on January 6, 2027, so Fish Audio is the long-term choice.
 * The browser's own voice is only the last fallback (in the dashboard).
 */
export interface Speaker {
  name: string;
  speak(text: string): Promise<{ audio: ArrayBuffer; contentType: string }>;
}

const SAFI_STYLE = 'You are Safi, a friendly safety colleague on a construction site. Speak naturally and warmly, ' +
  'at a calm, steady pace, like a person talking to a coworker. Clear words, no announcer voice. ' +
  'If the words are a warning, sound serious and steady, not cheerful.';

/** Short spoken replies only: a long text costs more and nobody listens to it on site. */
export const MAX_SPEECH_CHARS = 800;

function clip(text: string) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) throw new AppError('INVALID', 'nothing to say');
  return t.length > MAX_SPEECH_CHARS ? `${t.slice(0, MAX_SPEECH_CHARS - 1)}…` : t;
}

export function fishSpeaker(apiKey: string, voiceId: string, model = process.env.FISH_TTS_MODEL || 's2.1-pro'): Speaker {
  return {
    name: 'fish',
    async speak(text) {
      const res = await fetch('https://api.fish.audio/v1/tts', {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', model },
        body: JSON.stringify({ text: clip(text), reference_id: voiceId, format: 'mp3', mp3_bitrate: 64, latency: 'balanced', normalize: true }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new AppError('CONFLICT', `text-to-speech failed (Fish Audio ${res.status})`, (await res.text().catch(() => '')).slice(0, 300));
      return { audio: await res.arrayBuffer(), contentType: 'audio/mpeg' };
    },
  };
}

export function openAISpeaker(apiKey: string, voice = process.env.SAFI_OPENAI_VOICE || 'coral',
  baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1'): Speaker {
  return {
    name: 'openai',
    async speak(text) {
      const res = await fetch(`${baseUrl}/audio/speech`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: process.env.SAFI_OPENAI_TTS_MODEL || 'gpt-4o-mini-tts', voice, input: clip(text), instructions: SAFI_STYLE, response_format: 'mp3' }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new AppError('CONFLICT', `text-to-speech failed (OpenAI ${res.status})`, (await res.text().catch(() => '')).slice(0, 300));
      return { audio: await res.arrayBuffer(), contentType: 'audio/mpeg' };
    },
  };
}

/** The best voice this server is set up for, or null (the browser speaks instead). */
export function speakerFromEnv(env: Record<string, string | undefined> = process.env): Speaker | null {
  if (env.FISH_API_KEY && env.SAFI_VOICE_ID) return fishSpeaker(env.FISH_API_KEY, env.SAFI_VOICE_ID);
  if (env.OPENAI_API_KEY) return openAISpeaker(env.OPENAI_API_KEY);
  return null;
}
