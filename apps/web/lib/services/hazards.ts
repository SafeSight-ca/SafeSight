import { after } from 'next/server';
import type { Db, Queryable } from '../db';
import { one } from '../db';
import { roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import { isReviewer } from '../workflow';
import type { FileStorage } from '../storage';
import { normalizeFindings, type Finding, type HazardLevel, LEVELS } from '../hazards/findings';
import { hazardModels, type HazardModel, type HazardModels } from '../hazards/models';
import { catalogByModel } from '../hazards/catalog';
import { appChecksOn, workerSeen } from './hazard-models';
import { createDraft } from './records';
import { locationPaths } from './places';

/**
 * Hazard checks on photos (plan steps 1 and 2). A check never creates a record and
 * never sends an alert: its findings are suggestions that wait for a person.
 * Accepting one creates a safety observation draft, which then follows the normal steps.
 */

export interface HazardCheckRow {
  id: string; project_id: string; evidence_id: string; level: HazardLevel; model: string; model_version: string;
  status: 'done' | 'failed'; findings: number; error: string | null; duration_ms: number | null; created_at: string;
}
export interface HazardSuggestionRow {
  id: string; project_id: string; evidence_id: string; check_id: string; hazard_type: string; risk_level: 'low' | 'medium' | 'high';
  certainty: 'possible' | 'likely'; reason: string; box: { x: number; y: number; w: number; h: number } | null;
  status: 'new' | 'accepted' | 'dismissed'; record_id: string | null; created_at: string;
  decided_by?: string | null; decided_at?: string | null; dismiss_reason?: string | null;
}

export const DISMISS_REASONS = {
  crew: 'The worker said no',
  not_a_hazard: 'Not a hazard',
  already_handled: 'Already handled',
  wrong_place: 'Wrong place or item',
  duplicate: 'Already reported',
  other: 'Other',
} as const;
export type DismissReason = keyof typeof DISMISS_REASONS;

const sameModel = (a: HazardModel, b: HazardModel) => a.name === b.name && a.version === b.version;

async function reviewerIn(tx: Queryable, projectId: string, userId: string) {
  const role = await roleIn(tx, projectId, userId);
  if (!isReviewer(role)) throw notAllowed('AI hazard suggestions are for supervisors');
  return role;
}

interface PhotoRow { id: string; project_id: string; kind: string; file_ref: string | null; content_type: string | null }
const loadPhoto = (tx: Queryable, evidenceId: string) =>
  one<PhotoRow>(tx, 'select id, project_id, kind::text, file_ref, content_type from evidence where id = $1', [evidenceId]);

const doneCheck = (tx: Queryable, evidenceId: string, level: HazardLevel, model: string, version: string) =>
  one<HazardCheckRow>(tx,
    `select * from hazard_checks where evidence_id = $1 and level = $2 and model = $3 and model_version = $4 and status = 'done'`,
    [evidenceId, level, model, version]);

/**
 * Saves one check and its findings. Used by the app's own checks and by the overnight
 * worker's results. A photo is checked once per level and model version.
 */
export async function saveCheck(
  db: Db,
  ev: { id: string; project_id: string },
  input: { level: HazardLevel; model: string; version: string; findings: Finding[]; error: string | null; durationMs: number | null; requestedBy: string | null },
): Promise<{ check: HazardCheckRow | null; suggestions: HazardSuggestionRow[] }> {
  return db.transaction(async (tx) => {
    const rows = await tx.query<HazardCheckRow>(
      `insert into hazard_checks (project_id, evidence_id, level, model, model_version, status, findings, error, duration_ms, requested_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (evidence_id, level, model, model_version) where status = 'done' do nothing
       returning *`,
      [ev.project_id, ev.id, input.level, input.model, input.version, input.error ? 'failed' : 'done',
       input.error ? 0 : input.findings.length, input.error, input.durationMs, input.requestedBy]);
    const check = rows[0];
    if (!check) {
      // Checked at the same moment by another request: use that check.
      const other = await doneCheck(tx, ev.id, input.level, input.model, input.version);
      return { check: other ?? null, suggestions: other ? await tx.query<HazardSuggestionRow>('select * from hazard_suggestions where check_id = $1 order by created_at', [other.id]) : [] };
    }
    const suggestions: HazardSuggestionRow[] = [];
    if (!input.error) {
      for (const f of input.findings) {
        const [s] = await tx.query<HazardSuggestionRow>(
          `insert into hazard_suggestions (project_id, evidence_id, check_id, hazard_type, risk_level, certainty, reason, box)
           values ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb) returning *`,
          [ev.project_id, ev.id, check.id, f.hazardType, f.riskLevel, f.certainty, f.reason, f.box ? JSON.stringify(f.box) : null]);
        suggestions.push(s);
      }
    }
    return { check, suggestions };
  });
}

/**
 * Checks one photo with the model at `level`, once per model version. When the fast
 * check finds something and a different standard model is set, the standard model
 * takes a second look (the plan's "maybe goes on to the standard model").
 */
export async function checkPhoto(
  ctx: Ctx,
  input: { evidenceId: string; level?: HazardLevel; escalate?: boolean },
  models: HazardModels = hazardModels(),
): Promise<{ check: HazardCheckRow | null; suggestions: HazardSuggestionRow[]; skipped?: string }> {
  const level = input.level ?? 'fast';
  const model = models[level];
  if (!model) return { check: null, suggestions: [], skipped: `no ${level} model is set up` };

  const ev = await ctx.db.transaction(async (tx) => {
    const e = await loadPhoto(tx, input.evidenceId);
    if (!e) throw notFound('photo');
    await roleIn(tx, e.project_id, ctx.userId);
    return e;
  });
  if (ev.kind !== 'photo') throw invalid('only photos can be checked for hazards');
  if (!ev.file_ref) throw invalid('the photo has no file');

  const done = await doneCheck(ctx.db, ev.id, level, model.name, model.version);
  let result: { check: HazardCheckRow | null; suggestions: HazardSuggestionRow[] };
  if (done) {
    result = { check: done, suggestions: await ctx.db.query<HazardSuggestionRow>('select * from hazard_suggestions where check_id = $1 order by created_at', [done.id]) };
  } else {
    if (!ctx.storage) throw new AppError('CONFLICT', 'file storage is not configured');
    const file = await ctx.storage.download(ev.file_ref);
    const started = Date.now();
    let findings: Finding[] = [];
    let error: string | null = null;
    try {
      findings = await model.check({ data: file.data, contentType: ev.content_type ?? file.contentType });
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    }
    result = await saveCheck(ctx.db, ev, { level, model: model.name, version: model.version, findings, error, durationMs: Date.now() - started, requestedBy: ctx.userId });
  }

  const standard = models.standard;
  if ((input.escalate ?? true) && level === 'fast' && result.check?.status === 'done' && result.suggestions.length > 0 && standard && !sameModel(model, standard)) {
    const more = await checkPhoto(ctx, { evidenceId: ev.id, level: 'standard', escalate: false }, models);
    return { check: more.check ?? result.check, suggestions: [...result.suggestions, ...more.suggestions] };
  }
  return result;
}

/** After a photo is saved: check it without making the person wait. Does nothing when checks are off, or Claude is off for the project (Setup > AI models). */
export function scheduleHazardCheck(ctx: Ctx, evidenceId: string, projectId: string) {
  const models = hazardModels();
  if (!models.fast || !ctx.storage) return;
  const run = async () => {
    try { if (await appChecksOn(ctx.db, projectId)) await checkPhoto(ctx, { evidenceId }, models); } catch (e) { console.error('hazard check', e); }
  };
  try { after(run); } catch { void run(); }
}

/** The checks and suggestions on some photos, for the record page. Supervisors only. */
export async function hazardsForEvidence(ctx: Ctx, input: { projectId: string; evidenceIds: string[] }) {
  return ctx.db.transaction(async (tx) => {
    await reviewerIn(tx, input.projectId, ctx.userId);
    if (!input.evidenceIds.length) return { checks: [] as HazardCheckRow[], suggestions: [] as HazardSuggestionRow[] };
    const ids = input.evidenceIds.join(',');
    const checks = await tx.query<HazardCheckRow>(
      `select * from hazard_checks where project_id = $1 and evidence_id = any(string_to_array($2, ',')::uuid[]) order by created_at`, [input.projectId, ids]);
    const suggestions = await tx.query<HazardSuggestionRow>(
      `select * from hazard_suggestions where project_id = $1 and evidence_id = any(string_to_array($2, ',')::uuid[])
        order by case risk_level when 'high' then 0 when 'medium' then 1 else 2 end, created_at`, [input.projectId, ids]);
    return { checks, suggestions };
  });
}

// ---- The AI suggestions list (step 2) ---------------------------------------------

export interface SuggestionItem extends HazardSuggestionRow {
  model: string; model_version: string; level: HazardLevel;
  photo_url: string | null; captured_at: string; captured_by_name: string | null;
  place: string | null; location_id: string | null;
  linked_record_id: string | null; decided_by_name: string | null;
}

/** Where a photo belongs: its own place, or the place of the record it is on. */
const PLACE_SQL = `coalesce(e.location_id, (select r.location_id from record_evidence re join records r on r.id = re.record_id
                    where re.evidence_id = e.id order by re.linked_at limit 1))`;

/**
 * Supervisors' list. "new" = waiting for a decision, high risk first; "decided" =
 * accepted or dismissed, newest first.
 */
export async function listSuggestions(ctx: Ctx, input: { projectId: string; view?: 'new' | 'decided'; limit?: number }) {
  const view = input.view ?? 'new';
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const rows = await ctx.db.transaction(async (tx) => {
    await reviewerIn(tx, input.projectId, ctx.userId);
    return tx.query<SuggestionItem & { file_ref: string | null }>(
      `select s.*, c.model, c.model_version, c.level, e.file_ref, e.captured_at, cp.name as captured_by_name,
              ${PLACE_SQL} as location_id,
              (select re.record_id from record_evidence re where re.evidence_id = e.id order by re.linked_at limit 1) as linked_record_id,
              dp.name as decided_by_name
         from hazard_suggestions s
         join hazard_checks c on c.id = s.check_id
         join evidence e on e.id = s.evidence_id
         left join profiles cp on cp.id = e.captured_by
         left join profiles dp on dp.id = s.decided_by
        where s.project_id = $1 and ${view === 'new' ? `s.status = 'new'` : `s.status <> 'new'`}
        order by ${view === 'new' ? `case s.risk_level when 'high' then 0 when 'medium' then 1 else 2 end, s.created_at desc` : 's.decided_at desc'}
        limit $2`,
      [input.projectId, limit]);
  });
  const paths = await locationPaths(ctx.db, rows.map((r) => r.location_id).filter((x): x is string => !!x));
  const items: SuggestionItem[] = [];
  for (const { file_ref, ...r } of rows) {
    const url = file_ref && ctx.storage ? await ctx.storage.createDownloadUrl(file_ref).catch(() => null) : null;
    items.push({ ...r, photo_url: url, place: r.location_id ? paths.get(r.location_id) ?? null : null });
  }
  const [counts] = await ctx.db.query<{ waiting: number; high: number; last_day: number }>(
    `select count(*) filter (where status = 'new')::int as waiting,
            count(*) filter (where status = 'new' and risk_level = 'high')::int as high,
            count(*) filter (where created_at > now() - interval '1 day')::int as last_day
       from hazard_suggestions where project_id = $1`, [input.projectId]);
  return { items, counts };
}

/**
 * Accept: the supervisor agrees it is a hazard. Creates a safety observation draft
 * (origin "AI suggestion, accepted by a supervisor") with the photo, hazard type and
 * risk; from there it follows the normal steps. Safe to repeat.
 */
export async function acceptSuggestion(ctx: Ctx, input: { suggestionId: string; locationId?: string; riskLevel?: 'low' | 'medium' | 'high'; description?: string }) {
  if (ctx.actorType === 'ai') throw notAllowed('only a person can accept an AI suggestion');
  const s = await one<HazardSuggestionRow & { ev_location: string | null; ev_asset: string | null; captured_at: string }>(ctx.db,
    `select s.*, ${PLACE_SQL} as ev_location, e.asset_id as ev_asset, e.captured_at
       from hazard_suggestions s join evidence e on e.id = s.evidence_id where s.id = $1`, [input.suggestionId]);
  if (!s) throw notFound('suggestion');
  await ctx.db.transaction((tx) => reviewerIn(tx, s.project_id, ctx.userId));
  if (s.status === 'dismissed') throw new AppError('CONFLICT', 'this suggestion was dismissed');
  if (s.status === 'accepted' && s.record_id) return { recordId: s.record_id, created: false };
  const locationId = input.locationId ?? s.ev_location;
  if (!locationId) throw invalid('choose where this is: the photo has no place');
  const assetId = s.ev_asset && (!input.locationId || input.locationId === s.ev_location)
    ? (await one<{ id: string }>(ctx.db, 'select id from assets where id = $1 and location_id = $2', [s.ev_asset, locationId]))?.id
    : undefined;
  const draft = await createDraft(ctx, {
    clientId: s.id, // one suggestion, one record, however often Accept is pressed
    projectId: s.project_id,
    type: 'safety_observation',
    locationId,
    assetId,
    description: (input.description ?? s.reason).trim() || s.reason,
    fields: { hazard_type: s.hazard_type, risk_level: input.riskLevel ?? s.risk_level },
    evidenceIds: [s.evidence_id],
    origin: 'ai_suggested_reviewer_accepted',
    locationSource: 'reviewer_corrected',
    capturedAt: s.captured_at,
  });
  const recordId = (draft.record as { id: string }).id;
  await ctx.db.query(
    `update hazard_suggestions set status = 'accepted', record_id = $2, decided_by = $3, decided_at = now() where id = $1 and status <> 'dismissed'`,
    [s.id, recordId, ctx.userId]);
  return { recordId, created: draft.created };
}

/** Dismiss: not a hazard (or already handled). The reason is kept to measure the AI. */
export async function dismissSuggestion(ctx: Ctx, input: { suggestionId: string; reason: DismissReason; note?: string }) {
  if (!(input.reason in DISMISS_REASONS) || input.reason === 'crew') throw invalid('choose a reason');
  const s = await one<HazardSuggestionRow>(ctx.db, 'select * from hazard_suggestions where id = $1', [input.suggestionId]);
  if (!s) throw notFound('suggestion');
  await ctx.db.transaction((tx) => reviewerIn(tx, s.project_id, ctx.userId));
  if (s.status === 'accepted') throw new AppError('CONFLICT', 'this suggestion was already accepted');
  const note = input.note?.trim().slice(0, 300);
  const reason = input.reason === 'other' && note ? `other: ${note}` : input.reason;
  await ctx.db.query(
    `update hazard_suggestions set status = 'dismissed', dismiss_reason = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'new'`,
    [s.id, reason, ctx.userId]);
  return { dismissed: true };
}

// ---- Overnight check by a worker (for example on the DGX Spark) ---------------------

/** The worker's key: HAZARD_WORKER_TOKEN. Without it the worker routes are closed. */
export function workerTokenOk(header: string | null): boolean {
  const token = process.env.HAZARD_WORKER_TOKEN;
  if (!token || token.length < 16) return false;
  const given = header?.startsWith('Bearer ') ? header.slice(7) : '';
  if (given.length !== token.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** A failed photo is tried again after a pause, and at most this many times. */
const RETRY = { minutes: 30, times: 3 };

/** Projects where this model is off. A model that is not in the catalog has no switch: it is on. */
async function projectsWithout(db: Db, model: string): Promise<string[]> {
  const m = catalogByModel(model);
  if (!m) return [];
  try {
    return (await db.query<{ id: string }>(
      `select p.id from projects p left join hazard_model_settings s on s.project_id = p.id and s.model_key = $1
        where not coalesce(s.enabled, $2)`, [m.key, m.defaultOn])).map((r) => r.id);
  } catch (e) {
    if ((e as { code?: string }).code !== '42P01') throw e;
    return m.defaultOn ? [] : (await db.query<{ id: string }>('select id from projects')).map((r) => r.id); // migration 0011 has not run yet
  }
}

/**
 * Photos that still need a check by this model version (all projects where the model is
 * on), newest first, each with a short-lived download link. The worker pulls these.
 */
export async function hazardQueue(db: Db, storage: FileStorage, input: { level: HazardLevel; model: string; version: string; sinceHours?: number; limit?: number }) {
  if (!LEVELS.includes(input.level)) throw invalid('unknown level');
  const hours = Math.min(Math.max(input.sinceHours ?? 26, 1), 24 * 14);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  await workerSeen(db, input.model.trim().slice(0, 100), input.version.trim().slice(0, 100));
  const off = await projectsWithout(db, input.model);
  const rows = await db.query<{ id: string; project_id: string; file_ref: string; content_type: string | null; captured_at: string }>(
    `select e.id, e.project_id, e.file_ref, e.content_type, e.captured_at
       from evidence e
      where e.kind = 'photo' and e.file_ref is not null and e.captured_at > now() - make_interval(hours => $1)
        and not exists (select 1 from hazard_checks c where c.evidence_id = e.id and c.level = $2 and c.model = $3 and c.model_version = $4 and c.status = 'done')
        and not (e.project_id = any(string_to_array($6, ',')::uuid[]))
        and (select count(*) < $7 and coalesce(max(c.created_at) < now() - make_interval(mins => $8), true) from hazard_checks c
              where c.evidence_id = e.id and c.level = $2 and c.model = $3 and c.model_version = $4 and c.status = 'failed')
      order by e.captured_at desc limit $5`,
    [hours, input.level, input.model, input.version, limit, off.join(','), RETRY.times, RETRY.minutes]);
  const photos = [];
  for (const r of rows) {
    photos.push({ evidenceId: r.id, projectId: r.project_id, contentType: r.content_type ?? 'image/jpeg', capturedAt: r.captured_at, url: await storage.createDownloadUrl(r.file_ref, 900) });
  }
  return { photos };
}

/** The worker sends back what its model found on one photo. */
export async function saveWorkerResult(db: Db, input: { evidenceId: string; level: HazardLevel; model: string; version: string; findings?: unknown; error?: string; durationMs?: number }) {
  if (!LEVELS.includes(input.level)) throw invalid('unknown level');
  if (!input.model?.trim() || !input.version?.trim()) throw invalid('model and version are required');
  const ev = await loadPhoto(db, input.evidenceId);
  if (!ev || ev.kind !== 'photo') throw notFound('photo');
  await workerSeen(db, input.model.trim().slice(0, 100), input.version.trim().slice(0, 100));
  const findings = input.error ? [] : normalizeFindings({ findings: input.findings ?? [] });
  const out = await saveCheck(db, ev, {
    level: input.level, model: input.model.trim().slice(0, 100), version: input.version.trim().slice(0, 100), findings,
    error: input.error ? String(input.error).slice(0, 500) : null, durationMs: input.durationMs ?? null, requestedBy: null,
  });
  return { checkId: out.check?.id ?? null, suggestions: out.suggestions.length };
}

// ---- AI accuracy (plan: "Measuring mistakes") ---------------------------------------

export interface ModelAccuracy {
  model: string; model_version: string; level: HazardLevel;
  photos: number; failed: number; suggestions: number; accepted: number; dismissed: number; waiting: number;
  missed: number; high_missed: number;
}

/**
 * Per model version: how often its suggestions are right (accepted / decided), what it
 * missed (safety observations the crew reported on a photo it had checked, of a hazard
 * type it did not suggest), and how noisy it is (suggestions per photo).
 */
export async function hazardAccuracy(ctx: Ctx, input: { projectId: string }) {
  await ctx.db.transaction((tx) => reviewerIn(tx, input.projectId, ctx.userId));
  const models = await ctx.db.query<ModelAccuracy>(
    `with checks as (
       select * from hazard_checks where project_id = $1
     ), sugg as (
       select s.*, c.model, c.model_version, c.level from hazard_suggestions s join checks c on c.id = s.check_id
     ), crew as (
       select r.id, r.fields->>'hazard_type' as hazard_type, r.fields->>'risk_level' as risk_level, re.evidence_id
         from records r join record_evidence re on re.record_id = r.id
        where r.project_id = $1 and r.type = 'safety_observation' and r.origin = 'crew_identified' and r.fields ? 'hazard_type'
     ), misses as (
       select c.model, c.model_version, c.level, crew.id, bool_or(crew.risk_level = 'high') as high
         from crew join checks c on c.evidence_id = crew.evidence_id and c.status = 'done'
        where not exists (select 1 from hazard_suggestions s where s.check_id = c.id and s.hazard_type = crew.hazard_type)
        group by c.model, c.model_version, c.level, crew.id
     )
     select k.model, k.model_version, k.level,
            count(distinct k.evidence_id) filter (where k.status = 'done')::int as photos,
            count(*) filter (where k.status = 'failed')::int as failed,
            (select count(*) from sugg s where s.model = k.model and s.model_version = k.model_version and s.level = k.level)::int as suggestions,
            (select count(*) from sugg s where s.model = k.model and s.model_version = k.model_version and s.level = k.level and s.status = 'accepted')::int as accepted,
            (select count(*) from sugg s where s.model = k.model and s.model_version = k.model_version and s.level = k.level and s.status = 'dismissed')::int as dismissed,
            (select count(*) from sugg s where s.model = k.model and s.model_version = k.model_version and s.level = k.level and s.status = 'new')::int as waiting,
            (select count(*) from misses m where m.model = k.model and m.model_version = k.model_version and m.level = k.level)::int as missed,
            (select count(*) from misses m where m.model = k.model and m.model_version = k.model_version and m.level = k.level and m.high)::int as high_missed
       from checks k
      group by k.model, k.model_version, k.level
      order by max(k.created_at) desc`,
    [input.projectId]);
  const types = await ctx.db.query<{ hazard_type: string; suggested: number; accepted: number; dismissed: number }>(
    `select hazard_type, count(*)::int as suggested,
            count(*) filter (where status = 'accepted')::int as accepted,
            count(*) filter (where status = 'dismissed')::int as dismissed
       from hazard_suggestions where project_id = $1 group by hazard_type order by count(*) desc`, [input.projectId]);
  const reasons = await ctx.db.query<{ reason: string; n: number }>(
    `select split_part(dismiss_reason, ':', 1) as reason, count(*)::int as n from hazard_suggestions
      where project_id = $1 and status = 'dismissed' group by 1 order by 2 desc`, [input.projectId]);
  return { models, types, reasons };
}

/** For the Today page: waiting suggestions, high risk, and what the overnight (deep) check added. */
export async function hazardSummary(ctx: Ctx, input: { projectId: string }) {
  await ctx.db.transaction((tx) => reviewerIn(tx, input.projectId, ctx.userId));
  const [r] = await ctx.db.query<{ waiting: number; high: number; overnight: number; checked_last_day: number }>(
    `select (select count(*) from hazard_suggestions where project_id = $1 and status = 'new')::int as waiting,
            (select count(*) from hazard_suggestions where project_id = $1 and status = 'new' and risk_level = 'high')::int as high,
            (select count(*) from hazard_suggestions s join hazard_checks c on c.id = s.check_id
              where s.project_id = $1 and s.status = 'new' and c.level = 'deep' and s.created_at > now() - interval '1 day')::int as overnight,
            (select count(*) from hazard_checks where project_id = $1 and created_at > now() - interval '1 day')::int as checked_last_day`,
    [input.projectId]);
  return { waiting: r.waiting, high: r.high, overnight: r.overnight, checkedLastDay: r.checked_last_day };
}

// ---- On the glasses, Quiet mode (step 3) ---------------------------------------------

/**
 * A quick look at a photo for Safi, during a conversation: the fast model, at most
 * `ms` milliseconds. Returns null when checks are off, it fails or it is too slow,
 * so a conversation never waits long and never breaks because of the AI.
 */
export async function quickHazards(ctx: Ctx, evidenceId: string, ms = 8000, models: HazardModels = hazardModels()): Promise<HazardSuggestionRow[] | null> {
  if (!models.fast || !ctx.storage) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try {
    const out = await Promise.race([checkPhoto(ctx, { evidenceId, level: 'fast', escalate: false }, models).catch(() => null), slow]);
    return out && out.check?.status === 'done' ? out.suggestions : null;
  } finally { clearTimeout(timer); }
}

const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };
export const riskAbove = (a: string, b: string) => (RISK_RANK[a] ?? 1) > (RISK_RANK[b] ?? 1);

/**
 * The worker said yes (in a later reply) to a hazard Safi read out: it becomes a
 * safety observation draft, origin "AI suggestion, accepted by a person".
 */
export async function acceptSuggestionByCrew(ctx: Ctx, input: { suggestionId: string; locationId: string; assetId?: string; locationSource: 'voice_confirmed' | 'qr_scanned' }) {
  const s = await one<HazardSuggestionRow & { captured_at: string }>(ctx.db,
    'select s.*, e.captured_at from hazard_suggestions s join evidence e on e.id = s.evidence_id where s.id = $1', [input.suggestionId]);
  if (!s) throw notFound('suggestion');
  if (s.status === 'accepted' && s.record_id) return { recordId: s.record_id, created: false, missingFields: [] as string[] };
  if (s.status === 'dismissed') throw new AppError('CONFLICT', 'this suggestion was dismissed');
  const draft = await createDraft(ctx, {
    clientId: s.id, projectId: s.project_id, type: 'safety_observation', locationId: input.locationId, assetId: input.assetId,
    description: s.reason, fields: { hazard_type: s.hazard_type, risk_level: s.risk_level }, evidenceIds: [s.evidence_id],
    origin: 'ai_suggested_crew_accepted', personConfirmed: true, locationSource: input.locationSource, capturedAt: s.captured_at,
  });
  const recordId = (draft.record as { id: string }).id;
  await ctx.db.query(`update hazard_suggestions set status = 'accepted', record_id = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'new'`,
    [s.id, recordId, ctx.userId]);
  return { recordId, created: draft.created, missingFields: draft.missingFields };
}

/**
 * The worker said no. Low and medium: dismissed, with their reason. High risk: it stays
 * in the supervisors' list (plan decision: a "no" on a high risk still reaches a supervisor).
 */
export async function crewSaysNo(ctx: Ctx, input: { suggestionId: string; reason?: string }) {
  const s = await one<HazardSuggestionRow>(ctx.db, 'select * from hazard_suggestions where id = $1', [input.suggestionId]);
  if (!s) throw notFound('suggestion');
  await ctx.db.transaction((tx) => roleIn(tx, s.project_id, ctx.userId));
  if (s.status !== 'new') return { kept: false };
  if (s.risk_level === 'high') return { kept: true };
  const why = (input.reason ?? '').trim().slice(0, 200);
  await ctx.db.query(`update hazard_suggestions set status = 'dismissed', dismiss_reason = $2, decided_by = $3, decided_at = now() where id = $1 and status = 'new'`,
    [s.id, `crew${why ? `: ${why}` : ''}`, ctx.userId]);
  return { kept: false };
}

/** The Watch mode gate (proposed values in the plan, to agree with the company). */
export const WATCH_GATE = { decided: 200, right: 0.7 };
