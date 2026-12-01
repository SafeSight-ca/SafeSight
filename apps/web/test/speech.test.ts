/** Safi's voice: Fish Audio (Safi's own voice) when set up, else OpenAI, else the device voice. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SPEECH_CHARS, speakerFromEnv } from '../lib/voice/speech';

function fakeFetch() {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(new Uint8Array([0xff, 0xf3, 1, 2]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test('which voice: Fish Audio with Safi\'s voice id first, then OpenAI, else none', () => {
  assert.equal(speakerFromEnv({ FISH_API_KEY: 'f', SAFI_VOICE_ID: 'v', OPENAI_API_KEY: 'o' })?.name, 'fish');
  assert.equal(speakerFromEnv({ FISH_API_KEY: 'f', OPENAI_API_KEY: 'o' })?.name, 'openai', 'a Fish key without the voice id is not enough');
  assert.equal(speakerFromEnv({}), null);
});

test('Fish Audio gets the voice id and short text; OpenAI gets the calm Safi delivery', async () => {
  const f = fakeFetch();
  try {
    const fish = await speakerFromEnv({ FISH_API_KEY: 'fk', SAFI_VOICE_ID: 'avery123' })!.speak('  Saved   in Room 214. ');
    assert.equal(fish.contentType, 'audio/mpeg');
    assert.equal(f.calls[0].url, 'https://api.fish.audio/v1/tts');
    assert.equal(f.calls[0].headers.authorization, 'Bearer fk');
    assert.deepEqual([f.calls[0].body.text, f.calls[0].body.reference_id, f.calls[0].body.format], ['Saved in Room 214.', 'avery123', 'mp3']);

    await speakerFromEnv({ OPENAI_API_KEY: 'ok' })!.speak('x'.repeat(MAX_SPEECH_CHARS + 50));
    assert.match(f.calls[1].url, /\/audio\/speech$/);
    assert.equal(f.calls[1].body.model, 'gpt-4o-mini-tts');
    assert.match(String(f.calls[1].body.instructions), /Safi.*calm/);
    assert.equal(String(f.calls[1].body.input).length, MAX_SPEECH_CHARS, 'long text is cut');
  } finally { f.restore(); }
});
