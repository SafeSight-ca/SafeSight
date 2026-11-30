import { body, route } from '@/lib/http';
import { UpdateBody } from '@/lib/schemas';
import { getRecord, updateRecord } from '@/lib/services/records';

/** The field record: evidence (with signed URLs), actions, requests, history, and what you can do next. */
export const GET = route<{ id: string }>(async (_req, ctx, { id }) => getRecord(ctx, { recordId: id }));

export const PATCH = route<{ id: string }>(async (req, ctx, { id }) =>
  updateRecord(ctx, { recordId: id, ...(await body(req, UpdateBody)) }));
