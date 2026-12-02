import { AppError } from '../errors';

/**
 * Text to speech for Safi's replies, on the server so the key stays private: Fish Audio,
 * with Safi's own voice (Avery, the voice of the SafeSight YouTube videos). Needs
 * FISH_API_KEY; SAFI_VOICE_ID can pick another voice (the id in fish.audio/m/<id>).
 * Without a key the device's own voice speaks instead.
 */
export interface Speaker {
  name: string;
  speak(text: string): Promise<{ audio: ArrayBuffer; contentType: string }>;
}

/** Avery on Fish Audio: Safi's voice in the videos. */
export const SAFI_VOICE_ID = 'ba875f2fb2ea4a4e9b175821014984b6';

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

/** Safi's voice if this server has a Fish Audio key, else null (the device speaks instead). */
export function speakerFromEnv(env: Record<string, string | undefined> = process.env): Speaker | null {
  return env.FISH_API_KEY ? fishSpeaker(env.FISH_API_KEY, env.SAFI_VOICE_ID || SAFI_VOICE_ID) : null;
}
