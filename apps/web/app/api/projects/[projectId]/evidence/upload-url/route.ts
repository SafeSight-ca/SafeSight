import { body, route } from '@/lib/http';
import { UploadUrlBody } from '@/lib/schemas';
import { createUploadUrl } from '@/lib/services/evidence';

/** Step 1 of a capture: get a signed URL, then PUT the file to it. */
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) =>
  createUploadUrl(ctx, { projectId, ...(await body(req, UploadUrlBody)) }));
