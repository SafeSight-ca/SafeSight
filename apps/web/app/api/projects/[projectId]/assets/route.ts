import { query, route } from '@/lib/http';
import { invalid } from '@/lib/errors';
import { PlaceQuery } from '@/lib/schemas';
import { findAssets } from '@/lib/services/places';

/** ?q=door D214A&locationId=<active room> -> matches, each marked in or out of the active room. */
export const GET = route<{ projectId: string }>(async (req, ctx, { projectId }) => {
  const { q, locationId } = query(req, PlaceQuery);
  if (!q) throw invalid('q is required');
  return findAssets(ctx, { projectId, query: q, locationId });
});
