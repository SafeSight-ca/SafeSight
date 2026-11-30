import { body, route } from '@/lib/http';
import { EvidenceBody } from '@/lib/schemas';
import { createEvidence } from '@/lib/services/evidence';

/** Step 2 of a capture: save the evidence. Same clientId again = same item (offline retry). */
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  createEvidence(ctx, { projectId, ...(await body(req, EvidenceBody)) }));
