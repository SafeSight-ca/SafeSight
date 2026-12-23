/** Phase 13: smarter document search. Word search and search by meaning, merged (with a fake embedder). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { as, createTestDb, IDS } from './helpers';
import type { FileStorage } from '../lib/storage';
import type { Ctx } from '../lib/context';
import { documentUploadUrl, ingestDocument, searchDocuments } from '../lib/services/documents';
import { embedMissing, setEmbedderForTests, type Embedder } from '../lib/documents/embeddings';
import type { Db } from '../lib/db';

const P = IDS.project;

/**
 * A stand-in for a real embedding model: words that mean the same thing share one
 * "concept" number, so texts with the same meaning get close vectors.
 */
const SAME_MEANING: Record<string, string> = {
  fire: 'fire', frr: 'fire', flames: 'fire', protects: 'fire', rating: 'fire', rated: 'fire', 'fire-rated': 'fire',
  closer: 'closer', operator: 'closer', 'door operator': 'closer',
  hinge: 'hinge', hinges: 'hinge', butts: 'hinge',
  minutes: 'time', min: 'time',
  helmet: 'head', 'hard hat': 'head', hats: 'head',
  smoke: 'smoke', gasket: 'smoke', seal: 'smoke',
};
const fakeEmbedder = (): Embedder & { calls: number } => {
  const e = {
    name: 'fake-meaning', calls: 0,
    async embed(texts: string[]) {
      e.calls++;
      return texts.map((t) => {
        const v = new Array(1536).fill(0);
        for (const w of t.toLowerCase().match(/[a-z-]+/g) ?? []) {
          const c = SAME_MEANING[w];
          if (!c) continue;
          let h = 0; for (const ch of c) h = (h * 31 + ch.charCodeAt(0)) % 1536;
          v[h] += 1;
        }
        if (v.every((x) => x === 0)) { // no known meaning: a direction of its own
          let h = 7; for (const ch of t) h = (h * 33 + ch.charCodeAt(0)) % 1536;
          v[h] = 1;
        }
        const n = Math.hypot(...v);
        return v.map((x) => x / n);
      });
    },
  };
  return e;
};

function memoryStorage(files: Map<string, Buffer>): FileStorage {
  return {
    async createUploadUrl(path) { return { url: `memory://${path}` }; },
    async createDownloadUrl(path) { return `memory://${path}`; },
    async download(path) {
      const b = files.get(path)!;
      return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, contentType: 'text/plain' };
    },
  };
}
async function upload(db: Db, title: string, text: string) {
  const files = new Map<string, Buffer>();
  const sup: Ctx = { ...as(db, IDS.supervisor), storage: memoryStorage(files) };
  const { fileRef } = await documentUploadUrl(sup, { projectId: P, contentType: 'text/plain' });
  files.set(fileRef, Buffer.from(text));
  return ingestDocument(sup, { projectId: P, fileRef, contentType: 'text/plain', title, revision: '1' });
}
const SPEC = [
  'Door Specification',
  'Door D216A, Room 216. FRR 45 min assembly. Label required on the frame.',
  'Door D214B, Room 214. Concealed door operator, power off in fire alarm.',
  'Smoke control',
  'All corridor doors get a perimeter gasket.',
].join('\n');
const ask = (db: Db, question: string, extra: { assetId?: string } = {}) =>
  searchDocuments(as(db, IDS.workerA, 'ai'), { projectId: P, question, ...extra });

test('with meaning: "fire rating" finds "FRR 45 min", which word search alone misses', async () => {
  const db = await createTestDb();
  setEmbedderForTests(null);
  await upload(db, 'Door Specification', SPEC);
  const words = await ask(db, 'What protects against flames?');
  assert.equal(words.passages.length, 0, 'word search alone finds nothing');

  const fake = fakeEmbedder();
  setEmbedderForTests(fake);
  try {
    // Passages uploaded before embeddings were on get them now (the one-off backfill).
    assert.ok((await embedMissing(db, { projectId: P })) >= 3);
    assert.equal(await embedMissing(db, { projectId: P }), 0, 'nothing left to do');

    const flames = await ask(db, 'What protects against flames?');
    assert.ok(flames.passages.some((p) => /FRR 45 min/.test(p.content)), 'the same question, now found by meaning');
    const fire = await ask(db, 'What fire rating does this door need?', { assetId: IDS.d216a });
    assert.match(fire.passages[0].content, /FRR 45 min/);
    const seal = await ask(db, 'Do the doors need a smoke seal?');
    assert.match(seal.passages[0].content, /gasket/, 'found by meaning only');
  } finally { setEmbedderForTests(null); }
});

test('with meaning: a new upload is embedded at once, exact tags still win, and nothing close means not found', async () => {
  const db = await createTestDb();
  const fake = fakeEmbedder();
  setEmbedderForTests(fake);
  try {
    const out = await upload(db, 'Door Specification', SPEC);
    assert.equal(out.embedded, out.passages, 'every new passage has its vector');

    // The seed hardware schedule (no vectors) is still found by words, on the active door first.
    const closer = await ask(db, 'Which closer is specified?', { assetId: IDS.d214a });
    assert.match(closer.passages[0].content, /D214A/);
    assert.ok(closer.passages.every((p) => p.revision !== 'Rev B'), 'never a superseded revision');

    // "operator" means closer: D214B's operator line is found for its door.
    const op = await ask(db, 'What closer does this door have?', { assetId: IDS.d214b });
    assert.ok(op.passages.some((p) => /door operator/.test(p.content)));

    const none = await ask(db, 'What is the paint colour of the lobby?');
    assert.equal(none.passages.length, 0, 'no passage close in meaning or words: "not found"');
  } finally { setEmbedderForTests(null); }
});

test('the embedding model failing never breaks search: word search answers alone', async () => {
  const db = await createTestDb();
  setEmbedderForTests({ name: 'broken', async embed() { throw new Error('gateway down'); } });
  try {
    const out = await upload(db, 'Door Specification', SPEC);
    assert.equal(out.embedded, 0, 'the upload still worked');
    const r = await ask(db, 'Which closer is specified?', { assetId: IDS.d214a });
    assert.match(r.passages[0].content, /D214A/);
  } finally { setEmbedderForTests(null); }
});

test('a door named in the question comes first, even when other passages share more words', async () => {
  const db = await createTestDb();
  await upload(db, 'Door Specification', 'Door D216A, Room 216. FRR 20 min.\nFire door inspection\nFire doors: fire inspection every 6 months, fire labels readable.');
  const r = await ask(db, 'How long must D216A resist a fire?');
  assert.match(r.passages[0].content, /D216A/);
});
