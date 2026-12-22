import { z } from 'zod';
import { body, route } from '@/lib/http';
import { myWatchMode, setMyWatchMode } from '@/lib/services/watch-mode';

/**
 * Watch mode (the safety watch) for the signed-in person, for the phone's switch.
 * GET -> { allowed, mine, on }. POST { on } -> the same, after the change.
 * Turning it on fails (NOT_ALLOWED) until a project admin allows Watch mode.
 */
export const GET = route<{ projectId: string }>(async (_req, ctx, { projectId }) => myWatchMode(ctx, { projectId }));
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  setMyWatchMode(ctx, { projectId, ...(await body(req, z.object({ on: z.boolean() }))) }));
