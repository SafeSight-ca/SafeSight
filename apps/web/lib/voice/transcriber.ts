import { AppError } from '../errors';

export interface TranscriptionResult {
  text: string;
  model: string;
}

/** Speech to text behind one interface, so Whisper can be swapped (on-device, another API). */
export interface Transcriber {
  transcribe(audio: ArrayBuffer, opts: { contentType: string; fileName: string; prompt?: string }): Promise<TranscriptionResult>;
}

/**
 * OpenAI speech-to-text. The key stays on the server; the phone never sees it.
 * `prompt` carries site words (door tags, "closer", "hinge") so they are spelled right.
 */
export function createOpenAITranscriber(
  apiKey: string,
  model = process.env.TRANSCRIBE_MODEL || 'whisper-1',
  baseUrl = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
): Transcriber {
  return {
    async transcribe(audio, opts) {
      const form = new FormData();
      form.append('file', new Blob([audio], { type: opts.contentType }), opts.fileName);
      form.append('model', model);
      form.append('language', 'en');
      form.append('response_format', 'json');
      form.append('temperature', '0');
      if (opts.prompt) form.append('prompt', opts.prompt);
      const res = await fetch(`${baseUrl}/audio/transcriptions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new AppError('CONFLICT', `speech-to-text failed (${res.status})`, detail.slice(0, 300));
      }
      const json = (await res.json()) as { text?: string };
      return { text: (json.text ?? '').trim(), model };
    },
  };
}
