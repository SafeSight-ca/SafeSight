import { body, route } from '@/lib/http';
import { TransitionBody } from '@/lib/schemas';
import { transitionRecord } from '@/lib/services/records';

/** Runs one workflow event: approve, dismiss, request_evidence, submit_repair, accept_repair ... */
export const POST = route<{ id: string }>(async (req, ctx, { id }) =>
  transitionRecord(ctx, { recordId: id, ...(await body(req, TransitionBody)) }));
