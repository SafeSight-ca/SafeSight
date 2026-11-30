import { query, route } from '@/lib/http';
import { ScopeQuery } from '@/lib/schemas';
import { findOpenItems } from '@/lib/services/records';

/** "What is still open here?" ?locationId= or ?assetId= */
export const GET = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  findOpenItems(ctx, { projectId, ...query(req, ScopeQuery) }));
