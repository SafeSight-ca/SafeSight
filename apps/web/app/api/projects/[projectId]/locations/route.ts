import { query, route } from '@/lib/http';
import { PlaceQuery } from '@/lib/schemas';
import { findLocations, listLocations } from '@/lib/services/places';

/** ?q=Room 214 (spoken name or QR value) -> matches. Without q -> the whole location tree and assets. */
export const GET = route<{ projectId: string }>(async (req, ctx, { projectId }) => {
  const { q } = query(req, PlaceQuery);
  return q ? findLocations(ctx, { projectId, query: q }) : listLocations(ctx, { projectId });
});
