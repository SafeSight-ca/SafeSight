import { one, withActor } from '../db';
import { actorOf, assertCanView, loadRecord, partiesOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import { isReviewer, phaseOf } from '../workflow';
import { evidencePath } from '../storage';
import { assertLocationInProject, assetInProject } from './places';
import { scheduleHazardCheck } from './hazards';

export type EvidenceKind = 'photo' | 'voice_note' | 'reading' | 'clip';
export type LinkPurpose = 'original' | 'repair' | 'requested_view' | 'supporting';

/** Step 1 of a photo or voice upload: get a signed URL to PUT the file to. */
export async function createUploadUrl(ctx: Ctx, input: { projectId: string; clientId: string; contentType: string }) {
  if (!ctx.storage) throw new AppError('CONFLICT', 'file storage is not configured');
  await withActor(ctx.db, actorOf(ctx), (tx) => roleIn(tx, input.projectId, ctx.userId));
  const path = evidencePath(input.projectId, input.clientId, input.contentType);
  const { url, token } = await ctx.storage.createUploadUrl(path);
  return { fileRef: path, uploadUrl: url, token };
}

export interface CreateEvidenceInput {
  clientId: string;
  projectId: string;
  kind: EvidenceKind;
  fileRef?: string;
  contentType?: string;
  transcript?: string;
  reading?: Record<string, unknown>;
  locationId?: string;
  assetId?: string;
  capturedAt?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Step 2: save the evidence. Works before any record exists (capture first).
 * Sending the same clientId again returns the saved item (safe offline retry).
 */
export async function createEvidence(ctx: Ctx, input: CreateEvidenceInput) {
  const result = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const existing = await one(tx, 'select * from evidence where client_id = $1', [input.clientId]);
    if (existing) {
      if (existing.project_id !== input.projectId || existing.captured_by !== ctx.userId) {
        throw new AppError('CONFLICT', 'this clientId is already used');
      }
      return { evidence: existing, created: false };
    }
    if (input.kind === 'photo' || input.kind === 'clip') {
      const p = await one<{ settings: { camera_enabled?: boolean } }>(tx, 'select settings from projects where id = $1', [input.projectId]);
      if (p?.settings?.camera_enabled === false) throw notAllowed('camera use is turned off for this project');
    }
    if (input.fileRef && !input.fileRef.startsWith(`${input.projectId}/`)) throw invalid('fileRef must be inside the project folder');
    if (!input.fileRef && !input.transcript && !input.reading) throw invalid('evidence needs a file, a transcript or a reading');
    if (input.locationId) await assertLocationInProject(tx, input.projectId, input.locationId);
    if (input.assetId) await assetInProject(tx, input.projectId, input.assetId);
    const [evidence] = await tx.query(
      `insert into evidence (client_id, project_id, kind, file_ref, content_type, transcript, reading,
                             location_id, asset_id, captured_by, captured_at, metadata)
       values ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8, $9, $10, coalesce($11::timestamptz, now()), $12::text::jsonb)
       returning *`,
      [input.clientId, input.projectId, input.kind, input.fileRef ?? null, input.contentType ?? null, input.transcript ?? null,
       input.reading ? JSON.stringify(input.reading) : null, input.locationId ?? null, input.assetId ?? null,
       ctx.userId, input.capturedAt ?? null, JSON.stringify(input.metadata ?? {})],
    );
    return { evidence, created: true };
  });
  // A new photo gets a background hazard check (only when checks are turned on).
  if (result.created && input.kind === 'photo' && input.fileRef) scheduleHazardCheck(ctx, result.evidence.id, input.projectId);
  return result;
}

/** Whisper runs after the audio is saved. The transcript can be set once. */
export async function setTranscript(ctx: Ctx, input: { evidenceId: string; transcript: string; model: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const ev = await one(tx, 'select * from evidence where id = $1', [input.evidenceId]);
    if (!ev) throw notFound('evidence');
    const role = await roleIn(tx, ev.project_id, ctx.userId);
    if (ev.captured_by !== ctx.userId && !isReviewer(role)) throw notAllowed('only the person who captured it can add the transcript');
    if (ev.transcript) throw new AppError('CONFLICT', 'transcript is already set');
    const [updated] = await tx.query('update evidence set transcript = $2, transcript_model = $3 where id = $1 returning *', [ev.id, input.transcript, input.model]);
    return { evidence: updated };
  });
}

/** Adds evidence to a record. Reviewers, the record's creator, and people with work on it may do this. */
export async function linkEvidence(ctx: Ctx, input: { recordId: string; evidenceId: string; purpose: LinkPurpose }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId, true);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    await assertCanView(tx, rec, role, ctx.userId);
    const phase = phaseOf(rec.definition, rec.work_status);
    if (phase === 'done' || phase === 'terminal') throw new AppError('CONFLICT', `record is ${rec.work_status}; reopen it first`);
    if (!isReviewer(role)) {
      const p = await partiesOf(tx, rec, ctx.userId);
      if (!p.creator && !p.openActionOwner && !p.requestAssignee) throw notAllowed('you can only add evidence to your own or assigned records');
    }
    const ev = await one(tx, 'select id, project_id from evidence where id = $1', [input.evidenceId]);
    if (!ev || ev.project_id !== rec.project_id) throw notFound('evidence');
    const prior = await one(tx, 'select unlinked_at from record_evidence where record_id = $1 and evidence_id = $2', [rec.id, ev.id]);
    if (prior) {
      if (prior.unlinked_at) throw new AppError('CONFLICT', 'this evidence was removed from the record before');
      return { linked: true, already: true };
    }
    await tx.query('insert into record_evidence (record_id, evidence_id, purpose, linked_by) values ($1, $2, $3, $4)', [rec.id, ev.id, input.purpose, ctx.userId]);
    return { linked: true, already: false };
  });
}

/** Removes evidence from a record (it stays stored, and History keeps the old link). Reviewers only. */
export async function unlinkEvidence(ctx: Ctx, input: { recordId: string; evidenceId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId, true);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    if (!isReviewer(role)) throw notAllowed('only a reviewer can remove evidence from a record');
    const rows = await tx.query(
      'update record_evidence set unlinked_at = now(), unlinked_by = $3 where record_id = $1 and evidence_id = $2 and unlinked_at is null returning evidence_id',
      [rec.id, input.evidenceId, ctx.userId],
    );
    if (!rows.length) throw notFound('linked evidence');
    return { unlinked: true };
  });
}
