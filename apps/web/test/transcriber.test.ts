/** The real Whisper client, pointed at a local stand-in for the OpenAI API. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createOpenAITranscriber } from '../lib/voice/transcriber';
import { AppError } from '../lib/errors';

test('sends the audio as multipart with model, language and prompt; reads the text', async () => {
  let seen: { auth?: string; form?: FormData } = {};
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
    seen = { auth: req.headers.authorization, form };
    if (form.get('model') === 'broken') { res.writeHead(503); res.end('busy'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: '  The closer is missing.  ' }));
  });
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  try {
    const t = createOpenAITranscriber('sk-test', 'whisper-1', base);
    const audio = new TextEncoder().encode('RIFF....WAVE').buffer as ArrayBuffer;
    const r = await t.transcribe(audio, { contentType: 'audio/wav', fileName: 'note.wav', prompt: 'Door, closer. D214A.' });
    assert.deepEqual(r, { text: 'The closer is missing.', model: 'whisper-1' });
    assert.equal(seen.auth, 'Bearer sk-test');
    assert.equal(seen.form?.get('model'), 'whisper-1');
    assert.equal(seen.form?.get('language'), 'en');
    assert.equal(seen.form?.get('prompt'), 'Door, closer. D214A.');
    const file = seen.form?.get('file') as File;
    assert.equal(file.name, 'note.wav');
    assert.equal(file.type, 'audio/wav');
    assert.equal(await file.text(), 'RIFF....WAVE');

    const broken = createOpenAITranscriber('sk-test', 'broken', base);
    await assert.rejects(broken.transcribe(audio, { contentType: 'audio/wav', fileName: 'x.wav' }), (e: unknown) => e instanceof AppError && /503/.test(e.message));
  } finally {
    server.close();
  }
});
