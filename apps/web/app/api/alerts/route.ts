import { z } from 'zod';
import { query, route } from '@/lib/http';
import { listAlerts } from '@/lib/services/alerts';

const Q = z.object({ unread: z.enum(['0', '1']).optional(), limit: z.coerce.number().int().min(1).max(200).optional() });

/** The signed-in person's alerts (all projects), newest unread first, and the unread count. ?unread=1&limit= */
export const GET = route(async (req, ctx) => {
  const q = query(req, Q);
  return listAlerts(ctx, { unreadOnly: q.unread === '1', limit: q.limit });
});
