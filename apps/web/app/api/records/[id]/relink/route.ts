import { body, route } from '@/lib/http';
import { RelinkBody } from '@/lib/schemas';
import { relinkRecord } from '@/lib/services/records';

/** Points the record at another asset or room. */
export const POST = route<{ id: string }>(async (req, ctx, { id }) =>
  relinkRecord(ctx, { recordId: id, ...(await body(req, RelinkBody)) }));
