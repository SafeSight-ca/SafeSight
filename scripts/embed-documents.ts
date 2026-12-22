/**
 * One-off (and safe to run again): gives a search vector to every document passage that
 * has none, so documents uploaded before phase 13 are found by meaning too.
 *
 *   npm run embed:documents                 every project
 *   npm run embed:documents -- <projectId>  one project
 *
 * Needs DATABASE_URL and AI_GATEWAY_API_KEY in the .env file at the repo root.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createPostgresDb } from '../apps/web/lib/db-postgres';
import { embedder, embedMissing } from '../apps/web/lib/documents/embeddings';

const root = join(import.meta.dirname, '..');
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set (.env at the repo root).'); process.exit(1); }
const e = embedder();
if (!e) { console.error('No embedding model: set AI_GATEWAY_API_KEY in .env (and do not set DOC_EMBEDDINGS=off).'); process.exit(1); }

const db = createPostgresDb(process.env.DATABASE_URL);
const projectId = process.argv[2];
let total = 0;
for (;;) {
  const n = await embedMissing(db, { projectId, limit: 256 });
  total += n;
  if (n) console.log(`${total} passages done…`);
  if (n < 256) break;
}
const [left] = await db.query<{ n: number }>('select count(*)::int as n from document_chunks where embedding is null');
console.log(`Done with ${e.name}: ${total} passages got a vector. Passages still without one: ${left.n}.`);
process.exit(0);
