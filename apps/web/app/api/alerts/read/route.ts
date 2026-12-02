import { z } from 'zod';
import { body, route } from '@/lib/http';
import { markAlertsRead } from '@/lib/services/alerts';

const Body = z.object({ ids: z.array(z.guid()).max(200).optional() });

/** POST { ids? }: marks those alerts read, or all of them when ids is left out. */
export const POST = route(async (req, ctx) => markAlertsRead(ctx, await body(req, Body)));
