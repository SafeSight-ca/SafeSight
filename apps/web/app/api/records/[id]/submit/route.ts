import { route } from '@/lib/http';
import { submitForReview } from '@/lib/services/records';

/** Checks the draft is complete and logs that it was submitted for review. */
export const POST = route<{ id: string }>(async (_req, ctx, { id }) => submitForReview(ctx, { recordId: id }));
