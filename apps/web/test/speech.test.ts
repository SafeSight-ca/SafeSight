/** Safi's voice: Fish Audio (Avery, Safi's own voice) when the key is set, else the device voice. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SPEECH_CHARS, SAFI_VOICE_ID, speakerFromEnv } from '../lib/voice/speech';

function fakeFetch() {
  const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return new Response(new Uint8Array([0xff, 0xf3, 1, 2]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test('Fish Audio with Avery when the key is set; nothing else (the device speaks)', () => {
  assert.equal(speakerFromEnv({ FISH_API_KEY: 'f' })?.name, 'fish');
  assert.equal(speakerFromEnv({ OPENAI_API_KEY: 'o' }), null, 'no OpenAI voice');
  assert.equal(speakerFromEnv({}), null);
});

test('Fish Audio gets Avery, short text, MP3', async () => {
  const f = fakeFetch();
  try {
    const out = await speakerFromEnv({ FISH_API_KEY: 'fk' })!.speak('  Saved   in Room 214. ');
    assert.equal(out.contentType, 'audio/mpeg');
    assert.equal(f.calls[0].url, 'https://api.fish.audio/v1/tts');
    assert.equal(f.calls[0].headers.authorization, 'Bearer fk');
    assert.deepEqual([f.calls[0].body.text, f.calls[0].body.reference_id, f.calls[0].body.format], ['Saved in Room 214.', SAFI_VOICE_ID, 'mp3']);
    await speakerFromEnv({ FISH_API_KEY: 'fk', SAFI_VOICE_ID: 'other' })!.speak('x'.repeat(MAX_SPEECH_CHARS + 50));
    assert.equal(f.calls[1].body.reference_id, 'other');
    assert.equal(String(f.calls[1].body.text).length, MAX_SPEECH_CHARS, 'long text is cut');
  } finally { f.restore(); }
});
