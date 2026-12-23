import { z } from 'zod';
import { body, route } from '@/lib/http';
import { getTranscriber } from '@/lib/server';
import { transcriptOf } from '@/lib/services/voice';
import { myWaitingCount, registerOfflineCapture } from '@/lib/services/offline';

const guid = z.guid();
const Capture = z.object({
  clientId: guid,
  photoEvidenceId: guid.optional(),
  voiceEvidenceId: guid.optional(),
  capturedAt: z.string().min(10),
  locationId: guid.optional(),
  assetId: guid.optional(),
  locationSource: z.enum(['qr_scanned', 'voice_confirmed']).optional(),
  source: z.enum(['app', 'import']).optional(),
});

/**
 * Offline and sync (phase 7). The phone uploads a capture's photo and voice note (as
 * evidence, with the time they were taken), then registers them here as one capture.
 * POST -> { captureId, created, waiting }. GET -> { waiting } (mine, still to be filed).
 */
export const maxDuration = 60;
export const POST = route<{ projectId: string }>(async (req, ctx, { projectId }) => {
  const input = await body(req, Capture);
  const out = await registerOfflineCapture(ctx, { projectId, ...input });
  // The words are ready when Safi goes through it. Best effort: she can still show the photo.
  if (out.created && input.voiceEvidenceId) {
    try {
      await transcriptOf(ctx, getTranscriber(), { projectId, voiceEvidenceId: input.voiceEvidenceId, locationId: input.locationId });
    } catch (e) {
      console.error('offline transcript failed:', e instanceof Error ? e.message : e);
    }
  }
  return { ...out, ...(await myWaitingCount(ctx, { projectId })) };
});
export const GET = route<{ projectId: string }>(async (_req, ctx, { projectId }) => myWaitingCount(ctx, { projectId }));
