import { embedMany } from 'ai';
import type { Queryable } from '../db';

/**
 * Document search by meaning (phase 13). Each passage gets a vector; a question is
 * matched by vector similarity as well as by words, so "fire rating" finds "FRR 45 min".
 *
 * Settings (.env / Vercel):
 *   DOC_EMBEDDING_MODEL   AI Gateway embedding model (default openai/text-embedding-3-small, 1536 numbers,
 *                         the size of document_chunks.embedding)
 *   DOC_EMBEDDINGS=off    word search only
 * On when the AI Gateway can be reached (AI_GATEWAY_API_KEY, or running on Vercel).
 * Any failure falls back to word search: search never breaks because of embeddings.
 */
export interface Embedder {
  name: string;
  embed(texts: string[]): Promise<number[][]>;
}

export const DEFAULT_EMBEDDING_MODEL = 'openai/text-embedding-3-small';
export const EMBEDDING_SIZE = 1536;

let override: Embedder | null | undefined;
/** Tests: a fake embedder, or null for word search only. undefined = the real one. */
export function setEmbedderForTests(e: Embedder | null | undefined) { override = e; }

export function embedder(): Embedder | null {
  if (override !== undefined) return override;
  if (process.env.DOC_EMBEDDINGS === 'off') return null;
  if (!process.env.AI_GATEWAY_API_KEY && !process.env.VERCEL_OIDC_TOKEN && !process.env.VERCEL) return null;
  const model = process.env.DOC_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL;
  return {
    name: model,
    async embed(texts) {
      const out: number[][] = [];
      // The gateway takes batches; 64 passages a call keeps each request small.
      for (let i = 0; i < texts.length; i += 64) {
        const { embeddings } = await embedMany({ model, values: texts.slice(i, i + 64), abortSignal: AbortSignal.timeout(30_000), maxRetries: 1 });
        out.push(...embeddings);
      }
      for (const v of out) if (v.length !== EMBEDDING_SIZE) throw new Error(`${model} gives ${v.length} numbers; the database expects ${EMBEDDING_SIZE}`);
      return out;
    },
  };
}

/** pgvector's text form. */
export const toVector = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(',')}]`;

/** The question's vector, or null (no embedder, too slow, or an error): then word search alone. */
export async function questionVector(question: string, ms = 3000): Promise<number[] | null> {
  const e = embedder();
  if (!e) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    const got = await Promise.race([e.embed([question]).then((v) => v[0] ?? null), slow]);
    return got;
  } catch (err) {
    console.error('question embedding failed:', err instanceof Error ? err.message : err);
    return null;
  } finally { clearTimeout(timer); }
}

/**
 * Gives a vector to passages that have none (new uploads, and documents from before
 * phase 13). `projectId` limits it to one project. Returns how many were done.
 */
export async function embedMissing(db: Queryable, opts: { projectId?: string; documentId?: string; limit?: number } = {}): Promise<number> {
  const e = embedder();
  if (!e) return 0;
  const rows = await db.query<{ id: string; content: string; title: string }>(
    `select c.id, c.content, d.title from document_chunks c join documents d on d.id = c.document_id
      where c.embedding is null and ($1::uuid is null or d.project_id = $1) and ($2::uuid is null or d.id = $2)
      order by d.status = 'current' desc, d.uploaded_at desc limit $3`,
    [opts.projectId ?? null, opts.documentId ?? null, opts.limit ?? 2000]);
  if (!rows.length) return 0;
  // The title helps the meaning ("Door Hardware Schedule: ...").
  const vectors = await e.embed(rows.map((r) => `${r.title}: ${r.content}`));
  for (let i = 0; i < rows.length; i++) {
    await db.query('update document_chunks set embedding = $2::vector where id = $1', [rows[i].id, toVector(vectors[i])]);
  }
  return rows.length;
}
