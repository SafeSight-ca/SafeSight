import { body, route } from '@/lib/http';
import { UnlinkBody } from '@/lib/schemas';
import { unlinkEvidence } from '@/lib/services/evidence';

/** Removes evidence from this record (reviewers). The file and the old link stay in History. */
export const POST = route<{ id: string }>(async (req, ctx, { id }) =>
  unlinkEvidence(ctx, { recordId: id, ...(await body(req, UnlinkBody)) }));
