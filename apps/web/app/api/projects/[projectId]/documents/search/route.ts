import { body, route } from '@/lib/http';
import { SearchBody } from '@/lib/schemas';
import { searchDocuments } from '@/lib/services/documents';

/** Passages from CURRENT documents only, each with title and revision. Empty = no approved source. */
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  searchDocuments(ctx, { projectId, ...(await body(req, SearchBody)) }));
