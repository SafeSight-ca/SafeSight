import { query, route } from '@/lib/http';
import { ScopeQuery } from '@/lib/schemas';
import { getMyTasks } from '@/lib/services/tasks';

/** "What do I need to do here?" ?locationId= */
export const GET = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  getMyTasks(ctx, { projectId, locationId: query(req, ScopeQuery).locationId }));
