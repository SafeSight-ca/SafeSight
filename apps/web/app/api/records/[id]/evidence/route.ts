import { body, route } from '@/lib/http';
import { LinkBody } from '@/lib/schemas';
import { linkEvidence } from '@/lib/services/evidence';

/** Adds saved evidence to this record. */
export const POST = route<{ id: string }>(async (req, ctx, { id }) =>
  linkEvidence(ctx, { recordId: id, ...(await body(req, LinkBody)) }));
