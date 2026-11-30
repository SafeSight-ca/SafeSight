import { withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { invalid } from '../errors';

export interface Passage {
  chunkId: string;
  content: string;
  documentId: string;
  title: string;
  revision: string;
  rank: number;
}

/**
 * Agent tool search_documents. Only CURRENT document revisions are searched.
 * Passages about the active asset or room rank first. Returns the passages and
 * their source and revision; the agent writes the answer from them and must say
 * "not found" when the list is empty (source honesty).
 *
 * Full-text search for now. Vector search joins in when the embedding model is chosen.
 */
export async function searchDocuments(
  ctx: Ctx,
  input: { projectId: string; question: string; locationId?: string; assetId?: string; limit?: number },
): Promise<{ passages: Passage[] }> {
  if (!input.question.trim()) throw invalid('question is empty');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const rows = await tx.query<Passage>(
      `with q as (
         -- any word may match ("which closer is specified here" -> closer | specifi)
         select to_tsquery('english', coalesce(nullif(replace(plainto_tsquery('english', $2)::text, ' & ', ' | '), ''), 'nothing_to_find_x')) as tsq
       )
       select c.id as "chunkId", c.content, d.id as "documentId", d.title, d.revision,
              ts_rank(c.tsv, q.tsq)
                + case when $4::uuid is not null and c.asset_id = $4 then 1 else 0 end
                + case when $3::uuid is not null and c.location_id = $3 then 0.5 else 0 end as rank
         from document_chunks c
         join documents d on d.id = c.document_id
         cross join q
        where d.project_id = $1
          and d.status = 'current'
          and c.revision = d.revision
          and c.tsv @@ q.tsq
          and ($4::uuid is null or c.asset_id is null or c.asset_id = $4)
          and ($3::uuid is null or c.location_id is null or c.location_id = $3)
        order by rank desc
        limit $5`,
      [input.projectId, input.question, input.locationId ?? null, input.assetId ?? null, Math.min(input.limit ?? 3, 10)],
    );
    return { passages: rows.map((r) => ({ ...r, rank: Number(r.rank) })) };
  });
}
