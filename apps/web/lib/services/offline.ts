import { one, withActor, type Queryable } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import { isReviewer } from '../workflow';
import { createDraft } from './records';
import { locationPaths } from './places';

/**
 * Offline and sync (phase 7). With no signal, the phone keeps the photo and voice note
 * in its outbox. When the signal is back it uploads them (normal evidence, with the time
 * they were taken) and registers them here as one offline capture. Then:
 *  - Safi goes through them with the worker ("You took a photo at 10:42 and said ...
 *    Which room was that?") and makes the drafts (tool next_offline_capture), or
 *  - a supervisor makes a draft from one in the dashboard (Work > Offline), or dismisses it.
 * A capture is "filed" once its photo or voice note is on a record (worked out, not stored).
 */

export interface OfflineCaptureInput {
  projectId: string;
  clientId: string;
  photoEvidenceId?: string;
  voiceEvidenceId?: string;
  capturedAt: string;
  locationId?: string;
  assetId?: string;
  /** How the room was chosen on the phone at the time. */
  locationSource?: 'qr_scanned' | 'voice_confirmed';
  source?: 'app' | 'import';
}

export interface WaitingCapture {
  id: string; client_id: string; user_id: string; captured_at: string; created_at: string;
  photo_evidence_id: string | null; voice_evidence_id: string | null;
  location_id: string | null; asset_id: string | null; location_source: 'qr_scanned' | 'voice_confirmed' | null;
  source: string; location_name: string | null; asset_tag: string | null; asset_type: string | null;
  transcript: string | null; user_name: string | null; photo_ref: string | null;
}

/** Waiting = not on a record and not dismissed. */
const WAITING = `c.dismissed_at is null
  and not exists (select 1 from record_evidence re where re.evidence_id = c.photo_evidence_id or re.evidence_id = c.voice_evidence_id)`;

const SELECT = `select c.id, c.client_id, c.user_id, c.captured_at, c.created_at, c.photo_evidence_id, c.voice_evidence_id, c.location_id, c.asset_id,
         c.location_source::text as location_source, c.source, l.name as location_name, a.tag as asset_tag, a.type as asset_type,
         v.transcript, p.name as user_name, ph.file_ref as photo_ref
    from offline_captures c
    left join locations l on l.id = c.location_id
    left join assets a on a.id = c.asset_id
    left join evidence v on v.id = c.voice_evidence_id
    left join evidence ph on ph.id = c.photo_evidence_id
    left join profiles p on p.id = c.user_id`;

/** The phone registers a capture after uploading its files. A retry returns the same one. */
export async function registerOfflineCapture(ctx: Ctx, input: OfflineCaptureInput) {
  if (!input.photoEvidenceId && !input.voiceEvidenceId) throw invalid('an offline capture needs a photo or a voice note');
  const at = new Date(input.capturedAt);
  if (Number.isNaN(at.getTime())) throw invalid('capturedAt is not a time');
  if (at.getTime() > Date.now() + 5 * 60_000) throw invalid('capturedAt is in the future');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const existing = await one<{ id: string; project_id: string; user_id: string }>(tx, 'select id, project_id, user_id from offline_captures where client_id = $1', [input.clientId]);
    if (existing) {
      if (existing.project_id !== input.projectId || existing.user_id !== ctx.userId) throw new AppError('CONFLICT', 'this clientId is already used');
      return { captureId: existing.id, created: false };
    }
    for (const [id, kind] of [[input.photoEvidenceId, 'photo'], [input.voiceEvidenceId, 'voice_note']] as const) {
      if (!id) continue;
      const e = await one<{ project_id: string; captured_by: string; kind: string }>(tx, 'select project_id, captured_by, kind::text from evidence where id = $1', [id]);
      if (!e || e.project_id !== input.projectId) throw notFound(kind === 'photo' ? 'photo' : 'voice note');
      if (e.captured_by !== ctx.userId) throw notAllowed('you can only send your own captures');
      if (e.kind !== kind) throw invalid(`${kind === 'photo' ? 'photoEvidenceId' : 'voiceEvidenceId'} is not a ${kind === 'photo' ? 'photo' : 'voice note'}`);
    }
    let locationId = input.locationId ?? null;
    if (input.assetId) {
      const a = await one<{ project_id: string; location_id: string }>(tx, 'select project_id, location_id from assets where id = $1', [input.assetId]);
      if (!a || a.project_id !== input.projectId) throw notFound('item');
      if (locationId && a.location_id !== locationId) throw invalid('that item is not in that room');
      locationId = a.location_id;
    }
    if (locationId) {
      const l = await one<{ project_id: string }>(tx, 'select project_id from locations where id = $1', [locationId]);
      if (!l || l.project_id !== input.projectId) throw notFound('room');
    }
    const [row] = await tx.query<{ id: string }>(
      `insert into offline_captures (client_id, project_id, user_id, photo_evidence_id, voice_evidence_id, captured_at, location_id, asset_id, location_source, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::location_source, $10) returning id`,
      [input.clientId, input.projectId, ctx.userId, input.photoEvidenceId ?? null, input.voiceEvidenceId ?? null, at.toISOString(),
        locationId, input.assetId ?? null, locationId ? (input.locationSource ?? 'voice_confirmed') : null, input.source ?? 'app']);
    return { captureId: row.id, created: true };
  });
}

/** This worker's captures still waiting to be filed, oldest first. */
export async function waitingCaptures(db: Queryable, projectId: string, userId: string): Promise<WaitingCapture[]> {
  return db.query<WaitingCapture>(`${SELECT} where c.project_id = $1 and c.user_id = $2 and ${WAITING} order by c.captured_at, c.created_at`, [projectId, userId])
    .catch((e): WaitingCapture[] => { if ((e as { code?: string }).code === '42P01') return []; throw e; });
}

/** For the phone: how many of my captures still wait to be filed. */
export async function myWaitingCount(ctx: Ctx, input: { projectId: string }) {
  await roleIn(ctx.db, input.projectId, ctx.userId);
  return { waiting: (await waitingCaptures(ctx.db, input.projectId, ctx.userId)).length };
}

/** Supervisors (Work > Offline): every capture still waiting, with its photo and words. */
export async function listOfflineCaptures(ctx: Ctx, input: { projectId: string }) {
  const role = await roleIn(ctx.db, input.projectId, ctx.userId);
  if (!isReviewer(role)) throw notAllowed('offline captures are for supervisors');
  const rows = await ctx.db.query<WaitingCapture>(`${SELECT} where c.project_id = $1 and ${WAITING} order by c.captured_at desc limit 200`, [input.projectId]);
  const paths = await locationPaths(ctx.db, rows.map((r) => r.location_id).filter((x): x is string => !!x));
  const items = [];
  for (const r of rows) {
    const photoUrl = r.photo_ref && ctx.storage ? await ctx.storage.createDownloadUrl(r.photo_ref).catch(() => null) : null;
    items.push({ ...r, photo_url: photoUrl, place: r.location_id ? paths.get(r.location_id) ?? r.location_name : null });
  }
  return { items };
}

async function loadCapture(ctx: Ctx, captureId: string) {
  const c = await one<WaitingCapture & { project_id: string; dismissed_at: string | null }>(ctx.db,
    `${SELECT.replace('select c.id,', 'select c.project_id, c.dismissed_at, c.id,')} where c.id = $1`, [captureId]);
  if (!c) throw notFound('offline capture');
  const role = await roleIn(ctx.db, c.project_id, ctx.userId);
  return { c, role };
}

/** Not worth a record (a test photo, a duplicate). The owner or a supervisor. */
export async function dismissOfflineCapture(ctx: Ctx, input: { captureId: string; reason?: string }) {
  const { c, role } = await loadCapture(ctx, input.captureId);
  if (c.user_id !== ctx.userId && !isReviewer(role)) throw notAllowed('only the person who took it or a supervisor can dismiss it');
  if (c.dismissed_at) return { dismissed: false };
  await ctx.db.query('update offline_captures set dismissed_at = now(), dismissed_by = $2, dismiss_reason = $3 where id = $1 and dismissed_at is null',
    [c.id, ctx.userId, (input.reason ?? '').trim().slice(0, 200) || null]);
  return { dismissed: true };
}

/** A supervisor makes a draft from a capture (the worker never filed it). */
export async function fileOfflineCapture(ctx: Ctx, input: { captureId: string; type: string; locationId: string; assetId?: string; description?: string }) {
  if (ctx.actorType === 'ai') throw notAllowed('Safi files captures with the worker, not from the dashboard');
  const { c, role } = await loadCapture(ctx, input.captureId);
  if (!isReviewer(role)) throw notAllowed('only a supervisor can make a record from someone else\'s capture');
  if (c.dismissed_at) throw new AppError('CONFLICT', 'this capture was dismissed');
  const evidenceIds = [c.photo_evidence_id, c.voice_evidence_id].filter((x): x is string => !!x);
  const description = (input.description ?? '').trim() || c.transcript?.trim() || 'Captured offline';
  const out = await createDraft(ctx, {
    clientId: c.id, projectId: c.project_id, type: input.type, locationId: input.locationId, assetId: input.assetId || undefined,
    description, evidenceIds, origin: 'crew_identified', locationSource: 'reviewer_corrected', capturedAt: c.captured_at,
  });
  return { recordId: (out.record as { id: string }).id, missingFields: out.missingFields };
}

/** "10:42" in the project's time zone (the worker's clock on site). */
export async function localTime(db: Queryable, projectId: string, at: string) {
  const p = await one<{ tz: string | null }>(db, `select settings->>'time_zone' as tz from projects where id = $1`, [projectId]);
  const tz = p?.tz || 'America/Edmonton';
  const d = new Date(at);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' }).format(d);
  const sameDay = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d) === new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  return sameDay ? time : `${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d)} at ${time}`;
}


/** The record types a supervisor can make from a capture (latest workflow of each). */
export async function recordTypesFor(ctx: Ctx, input: { projectId: string }) {
  await roleIn(ctx.db, input.projectId, ctx.userId);
  return ctx.db.query<{ type: string; title: string }>(
    `select distinct on (workflow_type) workflow_type as type, definition->>'title' as title
       from workflow_definitions where project_id = $1 order by workflow_type, version desc`, [input.projectId]);
}
