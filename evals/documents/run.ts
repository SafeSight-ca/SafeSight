/**
 * Document search test (phase 13): 20 questions about the demo spec, asked with other
 * words than the spec uses. Passes when search by meaning + words finds the right passage
 * in the top 3 for at least 18, and no question that word search alone answered gets worse.
 *
 *   npm run eval:documents
 *
 * Needs AI_GATEWAY_API_KEY in the .env file at the repo root (the embedding model).
 * Uses a fresh test database with the demo spec; nothing touches your real data.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { as, createTestDb, IDS } from '../../apps/web/test/helpers';
import { documentUploadUrl, ingestDocument, searchDocuments } from '../../apps/web/lib/services/documents';
import { embedder, setEmbedderForTests } from '../../apps/web/lib/documents/embeddings';
import type { Ctx } from '../../apps/web/lib/context';

const root = join(import.meta.dirname, '..', '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
setEmbedderForTests(undefined); // the real model (the test helpers switch it off)
const real = embedder();
if (!real) { console.error('No embedding model: set AI_GATEWAY_API_KEY in the .env file at the repo root.'); process.exit(1); }

const spec = readFileSync(join(import.meta.dirname, 'demo-spec.txt'));
const questions = JSON.parse(readFileSync(join(import.meta.dirname, 'questions.json'), 'utf8')) as { q: string; expect: string }[];

const db = await createTestDb();
const files = new Map<string, Buffer>();
const sup: Ctx = {
  ...as(db, IDS.supervisor),
  storage: {
    async createUploadUrl(path) { return { url: `memory://${path}` }; },
    async createDownloadUrl(path) { return `memory://${path}`; },
    async download(path) { const b = files.get(path)!; return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, contentType: 'text/plain' }; },
  },
};
const { fileRef } = await documentUploadUrl(sup, { projectId: IDS.project, contentType: 'text/plain' });
files.set(fileRef, spec);
const up = await ingestDocument(sup, { projectId: IDS.project, fileRef, contentType: 'text/plain', title: 'Demo Tower specification', revision: '1' });
console.log(`Demo spec: ${up.passages} passages, ${up.embedded} with a vector (${real.name}).\n`);
if (!up.embedded) { console.error('The embedding model did not answer. Check AI_GATEWAY_API_KEY and the AI Gateway credits.'); process.exit(1); }

const worker = as(db, IDS.workerA, 'ai');
const place = async (q: string, expect: string) => {
  const { passages } = await searchDocuments(worker, { projectId: IDS.project, question: q, limit: 3 });
  const i = passages.findIndex((p) => p.content.includes(expect));
  return i < 0 ? null : i + 1;
};

let both = 0, words = 0, worse = 0;
console.log('Place in the top 3 (words only -> words + meaning)\n');
for (const { q, expect } of questions) {
  setEmbedderForTests(null);
  const w = await place(q, expect);
  setEmbedderForTests(real);
  const h = await place(q, expect);
  if (h) both++;
  if (w) words++;
  if (w && !h) worse++;
  console.log(`${(w ? `#${w}` : '-').padStart(3)} -> ${(h ? `#${h}` : '-').padEnd(3)} ${h ? ' ' : '!'} ${q}`);
}
const pass = both >= Math.ceil(questions.length * 0.9) && worse === 0;
console.log(`\nWords only: ${words} of ${questions.length}. Words + meaning: ${both} of ${questions.length}. Worse than words only: ${worse}.`);
console.log(pass ? 'PASS: at least 18 of 20, and nothing got worse.' : 'NOT YET: the goal is at least 18 of 20, and nothing worse than words only.');
process.exit(pass ? 0 : 1);
