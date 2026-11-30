import { body, query, route } from '@/lib/http';
import { DraftBody, RecordsQuery } from '@/lib/schemas';
import { createDraft, listRecords } from '@/lib/services/records';

/** ?status=draft,open&locationId=&assetId=&open=1 */
export const GET = route<{ projectId: string }>(async (req, ctx, { projectId }) => {
  const q = query(req, RecordsQuery);
  return listRecords(ctx, {
    projectId, statuses: q.status?.split(',').filter(Boolean), locationId: q.locationId, assetId: q.assetId,
    openOnly: q.open === '1', limit: q.limit,
  });
});

/** Creates a draft record. Returns missing required fields and open records on the same asset. */
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  createDraft(ctx, { projectId, ...(await body(req, DraftBody)) }));
