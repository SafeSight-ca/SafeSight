import { route } from '@/lib/http';
import { getMe } from '@/lib/services/me';

/** The signed-in user and their projects (with role). The phone calls this after sign-in. */
export const GET = route(async (_req, ctx) => getMe(ctx));
