import { after } from 'next/server';
import { one, withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import { isReviewer } from '../workflow';
import type { Finding, HazardLevel } from '../hazards/findings';
import { hazardModels, type HazardModel, type HazardModels } from '../hazards/models';

/**
 * Hazard checks on photos (plan step 1). A check never creates a record and never
 * sends an alert: its findings are suggestions that wait for a person.
 */

export interface HazardCheckRow {
  id: string; project_id: string; evidence_id: string; level: HazardLevel; model: string; model_version: string;
  status: 'done' | 'failed'; findings: number; error: string | null; duration_ms: number | null; created_at: string;
}
export interface HazardSuggestionRow {
  id: string; project_id: string; evidence_id: string; check_id: string; hazard_type: string; risk_level: 'low' | 'medium' | 'high';
  certainty: 'possible' | 'likely'; reason: string; box: { x: number; y: number; w: number; h: number } | null;
  status: 'new' | 'accepted' | 'dismissed'; record_id: string | null; created_at: string;
}

const sameModel = (a: HazardModel, b: HazardModel) => a.name === b.name && a.version === b.version;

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

  const ev = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    const e = await one<{ id: string; project_id: string; kind: string; file_ref: string | null; content_type: string | null; transcript: string | null }>(
      tx, 'select id, project_id, kind::text, file_ref, content_type, transcript from evidence where id = $1', [input.evidenceId]);
    if (!e) throw notFound('photo');
    await roleIn(tx, e.project_id, ctx.userId);
    return e;
  });
  if (ev.kind !== 'photo') throw invalid('only photos can be checked for hazards');
  if (!ev.file_ref) throw invalid('the photo has no file');

  const done = await one<HazardCheckRow>(ctx.db,
    `select * from hazard_checks where evidence_id = $1 and level = $2 and model = $3 and model_version = $4 and status = 'done'`,
    [ev.id, level, model.name, model.version]);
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
    result = await saveCheck(ctx, ev, level, model, findings, error, Date.now() - started);
  }

  const standard = models.standard;
  if ((input.escalate ?? true) && level === 'fast' && result.check?.status === 'done' && result.suggestions.length > 0 && standard && !sameModel(model, standard)) {
    const more = await checkPhoto(ctx, { evidenceId: ev.id, level: 'standard', escalate: false }, models);
    return { check: more.check ?? result.check, suggestions: [...result.suggestions, ...more.suggestions] };
  }
  return result;
}

async function saveCheck(ctx: Ctx, ev: { id: string; project_id: string }, level: HazardLevel, model: HazardModel, findings: Finding[], error: string | null, ms: number) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rows = await tx.query<HazardCheckRow>(
      `insert into hazard_checks (project_id, evidence_id, level, model, model_version, status, findings, error, duration_ms, requested_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict (evidence_id, level, model, model_version) where status = 'done' do nothing
       returning *`,
      [ev.project_id, ev.id, level, model.name, model.version, error ? 'failed' : 'done', error ? 0 : findings.length, error, ms, ctx.userId]);
    const check = rows[0];
    if (!check) {
      // Checked at the same moment by another request: use that check.
      const other = await one<HazardCheckRow>(tx,
        `select * from hazard_checks where evidence_id = $1 and level = $2 and model = $3 and model_version = $4 and status = 'done'`,
        [ev.id, level, model.name, model.version]);
      return { check: other ?? null, suggestions: other ? await tx.query<HazardSuggestionRow>('select * from hazard_suggestions where check_id = $1 order by created_at', [other.id]) : [] };
    }
    const suggestions: HazardSuggestionRow[] = [];
    if (!error) {
      for (const f of findings) {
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

/** After a photo is saved: check it without making the person wait. Does nothing when checks are off. */
export function scheduleHazardCheck(ctx: Ctx, evidenceId: string) {
  const models = hazardModels();
  if (!models.fast || !ctx.storage) return;
  const run = () => checkPhoto(ctx, { evidenceId }, models).then(() => undefined, (e) => console.error('hazard check', e));
  try { after(run); } catch { void run(); }
}

/**
 * The checks and suggestions on some photos, for the record page. Supervisors only:
 * in Quiet mode the crew never sees AI suggestions unless they ask.
 */
export async function hazardsForEvidence(ctx: Ctx, input: { projectId: string; evidenceIds: string[] }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    if (!isReviewer(role)) throw notAllowed('AI hazard suggestions are for supervisors');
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
