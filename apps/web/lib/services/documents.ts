import { withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { invalid } from '../errors';
import { randomUUID } from 'node:crypto';
import { AppError, notAllowed, notFound } from '../errors';
import { isReviewer } from '../workflow';
import { DOCUMENT_TYPES, extractPages } from '../documents/extract';
import { chunkPages, type ChunkAsset, type ChunkLocation } from '../documents/chunk';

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

// ---------------------------------------------------------------- uploads


export interface DocumentRow {
  id: string; title: string; doc_type: string; revision: string; status: 'current' | 'superseded';
  uploaded_at: string; uploaded_by_name: string | null; page_count: number | null; chunks: number; has_file: boolean;
}

/** All documents of a project, current first, with how many search passages each has. */
export async function listDocuments(ctx: Ctx, input: { projectId: string }): Promise<{ documents: DocumentRow[]; canUpload: boolean }> {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const documents = await tx.query<DocumentRow>(
      `select d.id, d.title, d.doc_type, d.revision, d.status::text as status, d.uploaded_at, p.name as uploaded_by_name,
              d.page_count, (select count(*)::int from document_chunks c where c.document_id = d.id) as chunks,
              d.file_ref is not null as has_file
         from documents d left join profiles p on p.id = d.uploaded_by
        where d.project_id = $1
        order by d.title, (d.status = 'current') desc, d.uploaded_at desc, d.revision desc`, [input.projectId]);
    return { documents, canUpload: isReviewer(role) };
  });
}

/** Step 1 of an upload (reviewers): a signed URL for the file. */
export async function documentUploadUrl(ctx: Ctx, input: { projectId: string; contentType: string }) {
  if (!ctx.storage) throw new AppError('CONFLICT', 'file storage is not configured');
  const ext = DOCUMENT_TYPES[input.contentType];
  if (!ext) throw invalid('upload a PDF or a text file');
  await withActor(ctx.db, actorOf(ctx), async (tx) => {
    if (!isReviewer(await roleIn(tx, input.projectId, ctx.userId))) throw notAllowed('only reviewers and admins add documents');
  });
  const fileRef = `${input.projectId}/documents/${randomUUID()}.${ext}`;
  const { url } = await ctx.storage.createUploadUrl(fileRef);
  return { fileRef, uploadUrl: url };
}

/**
 * Step 2: read the uploaded file into search passages. A new revision of an existing
 * title becomes the current one and the old revision is marked superseded, in one step.
 * The agent only ever searches current revisions.
 */
export async function ingestDocument(ctx: Ctx, input: {
  projectId: string; fileRef: string; contentType: string; title: string; revision: string; docType?: string;
}) {
  const title = input.title.trim();
  const revision = input.revision.trim();
  if (!title || !revision) throw invalid('a title and a revision are needed');
  if (!input.fileRef.startsWith(`${input.projectId}/documents/`)) throw invalid('that file is not a document of this project');
  if (!ctx.storage) throw new AppError('CONFLICT', 'file storage is not configured');
  await withActor(ctx.db, actorOf(ctx), async (tx) => {
    if (!isReviewer(await roleIn(tx, input.projectId, ctx.userId))) throw notAllowed('only reviewers and admins add documents');
  });

  // Read the file before touching the database: a bad file changes nothing.
  const file = await ctx.storage.download(input.fileRef);
  const pages = await extractPages(file.data, input.contentType);

  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const same = await tx.query<{ id: string }>(
      'select id from documents where project_id = $1 and lower(title) = lower($2) and lower(revision) = lower($3)', [input.projectId, title, revision]);
    if (same.length) throw new AppError('CONFLICT', `${title} ${revision} is already uploaded; use a new revision name`);
    const assets = await tx.query<ChunkAsset>('select id, tag, location_id from assets where project_id = $1', [input.projectId]);
    const locations = await tx.query<ChunkLocation>('select id, name from locations where project_id = $1', [input.projectId]);
    const chunks = chunkPages(pages, assets, locations);
    if (!chunks.length) throw invalid('no text was found in this file');

    const superseded = await tx.query<{ revision: string }>(
      `update documents set status = 'superseded' where project_id = $1 and lower(title) = lower($2) and status = 'current' returning revision`,
      [input.projectId, title]);
    const [doc] = await tx.query<{ id: string }>(
      `insert into documents (project_id, title, doc_type, revision, status, file_ref, uploaded_by, content_type, page_count)
       values ($1, $2, $3, $4, 'current', $5, $6, $7, $8) returning id`,
      [input.projectId, title, input.docType?.trim() || 'other', revision, input.fileRef, ctx.userId, input.contentType, pages.length]);
    for (const c of chunks) {
      await tx.query(
        'insert into document_chunks (document_id, revision, location_id, asset_id, content, page) values ($1, $2, $3, $4, $5, $6)',
        [doc.id, revision, c.locationId, c.assetId, c.content, c.page]);
    }
    return { documentId: doc.id, pages: pages.length, passages: chunks.length, replaced: superseded[0]?.revision ?? null };
  });
}

/** A short-lived link to open the original file. */
export async function documentDownloadUrl(ctx: Ctx, input: { documentId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const [d] = await tx.query<{ project_id: string; file_ref: string | null }>('select project_id, file_ref from documents where id = $1', [input.documentId]);
    if (!d) throw notFound('document');
    await roleIn(tx, d.project_id, ctx.userId);
    if (!d.file_ref || !ctx.storage) throw notFound('file');
    return { url: await ctx.storage.createDownloadUrl(d.file_ref, 600) };
  });
}
