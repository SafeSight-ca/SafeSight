import { z } from 'zod';

const guid = z.guid();
const json = z.record(z.string(), z.unknown());

export const UploadUrlBody = z.object({ clientId: guid, contentType: z.string().min(3) });

export const EvidenceBody = z.object({
  clientId: guid,
  kind: z.enum(['photo', 'voice_note', 'reading', 'clip']),
  fileRef: z.string().optional(),
  contentType: z.string().optional(),
  transcript: z.string().optional(),
  reading: json.optional(),
  locationId: guid.optional(),
  assetId: guid.optional(),
  capturedAt: z.iso.datetime({ offset: true }).optional(),
  metadata: json.optional(),
});

export const TranscriptBody = z.object({ transcript: z.string().min(1), model: z.string().min(1) });

export const DraftBody = z.object({
  clientId: guid,
  type: z.string().min(1),
  locationId: guid,
  assetId: guid.optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  fields: json.optional(),
  evidenceIds: z.array(guid).max(50).optional(),
  origin: z.enum(['crew_identified', 'ai_suggested_crew_accepted', 'ai_suggested_pending']),
  locationSource: z.enum(['voice_confirmed', 'qr_scanned', 'camera_suggested_confirmed', 'reviewer_corrected']),
  capturedAt: z.iso.datetime({ offset: true }).optional(),
});

export const UpdateBody = z.object({
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  fields: json.optional(),
  acceptAiSuggestion: z.boolean().optional(),
});

export const RelinkBody = z.object({ assetId: guid.nullable().optional(), locationId: guid.optional() })
  .refine((b) => b.assetId !== undefined || b.locationId !== undefined, 'assetId or locationId is required');

export const TransitionBody = z.object({
  event: z.string().min(1),
  reason: z.string().optional(),
  instruction: z.string().optional(),
  ownerId: guid.optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  evidenceId: guid.optional(),
  assignedTo: guid.optional(),
});

export const LinkBody = z.object({ evidenceId: guid, purpose: z.enum(['original', 'repair', 'requested_view', 'supporting']).default('supporting') });
export const UnlinkBody = z.object({ evidenceId: guid });

export const SearchBody = z.object({
  question: z.string().min(1).max(500),
  locationId: guid.optional(),
  assetId: guid.optional(),
  limit: z.number().int().min(1).max(10).optional(),
});

export const RecordsQuery = z.object({
  status: z.string().optional(),
  locationId: guid.optional(),
  assetId: guid.optional(),
  open: z.enum(['0', '1']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export const PlaceQuery = z.object({ q: z.string().optional(), locationId: guid.optional() });
export const ScopeQuery = z.object({ locationId: guid.optional(), assetId: guid.optional() });

export const VoiceBody = z.object({
  mode: z.enum(['capture', 'ask', 'answer']),
  voiceEvidenceId: guid,
  photoEvidenceId: guid.optional(),
  locationId: guid,
  assetId: guid.optional(),
  locationSource: z.enum(['voice_confirmed', 'qr_scanned', 'camera_suggested_confirmed', 'reviewer_corrected']).optional(),
  recordClientId: guid.optional(),
  recordId: guid.optional(),
  type: z.string().optional(),
});

/** One agent turn: typed text, or a saved voice note to transcribe; plus this turn's photo or QR scan. */
export const AgentBody = z.object({
  text: z.string().max(2000).optional(),
  voiceEvidenceId: guid.optional(),
  photoEvidenceId: guid.optional(),
  qrCode: z.string().max(200).optional(),
  newSession: z.boolean().optional(),
}).refine((b) => b.text?.trim() || b.voiceEvidenceId || b.photoEvidenceId || b.qrCode, 'send text, a voice note, a photo or a QR code');
