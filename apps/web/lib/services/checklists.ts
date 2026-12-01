import { createHash } from 'node:crypto';
import { one, withActor, type Queryable } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notFound } from '../errors';
import { createDraft } from './records';
import { locationPaths } from './places';

/**
 * Step-by-step checklists (phase 8). A template (config/checklists/*.json) lists the
 * steps; a run is one checklist on one asset. Answers are append-only: the latest
 * answer for a step counts, older ones stay as history. A failed step can create a
 * draft record (for example a deficiency) with the photo, capture-first.
 */
export interface ChecklistStep {
  id: string;
  text: string;
  ask: string;
  answer: 'pass_fail' | 'pass_fail_na' | 'reading' | 'photo';
  unit?: string;
  min?: number;
  max?: number;
  photo?: 'always' | 'on_fail' | 'never';
  on_fail?: { create: string };
}
export interface ChecklistDefinition {
  checklist: string;
  version: number;
  title: string;
  description?: string;
  applies_to?: { asset_type?: string };
  steps: ChecklistStep[];
}
export type Result = 'pass' | 'fail' | 'na' | 'done';

export interface StepView extends ChecklistStep {
  n: number;
  result?: Result;
  value?: number | null;
  note?: string | null;
  evidenceId?: string | null;
  photoUrl?: string | null;
  recordId?: string | null;
  answeredBy?: string | null;
  answeredAt?: string;
  corrected?: boolean;
}
export interface RunView {
  id: string;
  projectId: string;
  title: string;
  checklist: string;
  status: 'in_progress' | 'completed';
  assetId: string | null;
  assetTag: string | null;
  locationId: string;
  locationPath: string;
  startedBy: string | null;
  startedAt: string;
  completedAt: string | null;
  steps: StepView[];
  progress: { done: number; total: number };
  fails: number;
  next: StepView | null;
}

interface RunRow {
  id: string; project_id: string; template_id: string; asset_id: string | null; location_id: string; status: 'in_progress' | 'completed';
  started_by: string; started_at: string; completed_at: string | null; definition: ChecklistDefinition; asset_tag: string | null; started_by_name: string | null;
}

const RUN_SQL = `select r.*, t.definition, a.tag as asset_tag, p.name as started_by_name
                   from checklist_runs r join checklist_templates t on t.id = r.template_id
                   left join assets a on a.id = r.asset_id left join profiles p on p.id = r.started_by`;

/** The checklists that fit an asset (by its type), latest version of each. */
export async function listTemplates(ctx: Ctx, input: { projectId: string; assetId?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    return { templates: await templatesFor(tx, input.projectId, input.assetId) };
  });
}

async function templatesFor(tx: Queryable, projectId: string, assetId?: string) {
  const rows = await tx.query<{ id: string; definition: ChecklistDefinition }>(
    `select distinct on (checklist) id, definition from checklist_templates where project_id = $1 order by checklist, version desc`, [projectId]);
  if (!assetId) return rows;
  const asset = await one<{ type: string; project_id: string }>(tx, 'select type, project_id from assets where id = $1', [assetId]);
  if (!asset || asset.project_id !== projectId) throw notFound('asset');
  return rows.filter((r) => !r.definition.applies_to?.asset_type || r.definition.applies_to.asset_type === asset.type);
}

/**
 * Starts a checklist on an asset, or continues the one already open there
 * (also when another person started it). With one checklist for the asset type,
 * its name may be left out.
 */
export async function startChecklist(ctx: Ctx, input: { projectId: string; assetId: string; checklist?: string }): Promise<{ run: RunView; resumed: boolean }> {
  const { runId, resumed } = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const fits = await templatesFor(tx, input.projectId, input.assetId);
    const wanted = input.checklist?.trim().toLowerCase();
    const matches = wanted
      ? fits.filter((t) => t.definition.checklist === wanted || t.definition.title.toLowerCase() === wanted || t.definition.title.toLowerCase().includes(wanted))
      : fits;
    if (!matches.length) throw invalid(fits.length ? `no checklist "${input.checklist}" for this asset; there is: ${fits.map((t) => t.definition.title).join(', ')}` : 'there is no checklist for this kind of asset');
    if (matches.length > 1) throw new AppError('INVALID', `which checklist: ${matches.map((t) => t.definition.title).join(', or ')}?`);
    const tpl = matches[0];
    const open = await one<{ id: string }>(tx,
      `select r.id from checklist_runs r join checklist_templates t on t.id = r.template_id
        where r.asset_id = $1 and r.status = 'in_progress' and t.checklist = $2 limit 1`, [input.assetId, tpl.definition.checklist]);
    if (open) return { runId: open.id, resumed: true };
    const asset = await one<{ location_id: string }>(tx, 'select location_id from assets where id = $1', [input.assetId]);
    const [run] = await tx.query<{ id: string }>(
      `insert into checklist_runs (project_id, template_id, asset_id, location_id, started_by) values ($1, $2, $3, $4, $5) returning id`,
      [input.projectId, tpl.id, input.assetId, asset!.location_id, ctx.userId]);
    return { runId: run.id, resumed: false };
  });
  return { run: await getRun(ctx, { runId }), resumed };
}

/** One run with each step's latest answer, the progress and the next step to ask. */
export async function getRun(ctx: Ctx, input: { runId: string }): Promise<RunView> {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const run = await one<RunRow>(tx, `${RUN_SQL} where r.id = $1`, [input.runId]);
    if (!run) throw notFound('checklist');
    await roleIn(tx, run.project_id, ctx.userId);
    return view(tx, ctx, run);
  });
}

async function view(tx: Queryable, ctx: Ctx, run: RunRow): Promise<RunView> {
  const answers = await tx.query<{ step_id: string; result: Result; value: string | null; note: string | null; evidence_id: string | null; file_ref: string | null;
    record_id: string | null; answered_by_name: string | null; answered_at: string; n: number }>(
    `select a.step_id, a.result, a.value, a.note, a.evidence_id, e.file_ref, a.record_id, p.name as answered_by_name, a.answered_at,
            count(*) over (partition by a.step_id)::int as n,
            row_number() over (partition by a.step_id order by a.answered_at desc, a.id desc) as rn
       from checklist_answers a left join evidence e on e.id = a.evidence_id left join profiles p on p.id = a.answered_by
      where a.run_id = $1`, [run.id]);
  const latest = new Map(answers.filter((a) => Number((a as unknown as { rn: number }).rn) === 1).map((a) => [a.step_id, a]));
  const steps: StepView[] = [];
  for (const [i, s] of run.definition.steps.entries()) {
    const a = latest.get(s.id);
    steps.push({
      ...s, n: i + 1,
      ...(a ? {
        result: a.result, value: a.value === null ? null : Number(a.value), note: a.note, evidenceId: a.evidence_id, recordId: a.record_id,
        answeredBy: a.answered_by_name, answeredAt: a.answered_at, corrected: a.n > 1,
        photoUrl: a.file_ref && ctx.storage ? await ctx.storage.createDownloadUrl(a.file_ref).catch(() => null) : null,
      } : {}),
    });
  }
  const done = steps.filter((s) => s.result).length;
  const paths = await locationPaths(tx, [run.location_id]);
  return {
    id: run.id, projectId: run.project_id, title: run.definition.title, checklist: run.definition.checklist, status: run.status,
    assetId: run.asset_id, assetTag: run.asset_tag, locationId: run.location_id, locationPath: paths.get(run.location_id) ?? '',
    startedBy: run.started_by_name, startedAt: run.started_at, completedAt: run.completed_at,
    steps, progress: { done, total: steps.length }, fails: steps.filter((s) => s.result === 'fail').length,
    next: steps.find((s) => !s.result) ?? null,
  };
}

export interface AnswerInput {
  runId: string;
  /** Default: the next unanswered step. Give it to correct an earlier answer. */
  stepId?: string;
  result?: 'pass' | 'fail' | 'na';
  /** For reading steps (for example seconds). Pass or fail comes from the step's limits. */
  value?: number;
  note?: string;
  evidenceId?: string;
}

/**
 * Records one answer. A failed step with `on_fail` creates a draft record of that
 * type on the same asset, with the photo if there is one (capture first: a missing
 * photo does not block it; the draft then asks for it).
 */
export async function answerStep(ctx: Ctx, input: AnswerInput): Promise<{ run: RunView; step: StepView; createdRecordId: string | null; missing: string[] }> {
  const before = await getRun(ctx, { runId: input.runId });
  const step = input.stepId ? before.steps.find((s) => s.id === input.stepId) : before.next;
  if (!step) throw invalid(input.stepId ? `unknown step "${input.stepId}"` : 'every step is already answered');

  // Work out the result from the step's answer type.
  let result: Result;
  let value: number | null = null;
  switch (step.answer) {
    case 'reading': {
      if (input.value === undefined || !Number.isFinite(input.value)) throw invalid(`a number is needed${step.unit ? ` in ${step.unit}` : ''}`, { ask: step.ask });
      value = input.value;
      result = (step.min === undefined || value >= step.min) && (step.max === undefined || value <= step.max) ? 'pass' : 'fail';
      break;
    }
    case 'photo':
      if (!input.evidenceId) throw invalid('this step needs a photo', { ask: step.ask });
      result = 'done';
      break;
    case 'pass_fail_na':
      if (!input.result) throw invalid('say pass, fail or not applicable', { ask: step.ask });
      result = input.result;
      break;
    default:
      if (input.result !== 'pass' && input.result !== 'fail') throw invalid('say pass or fail', { ask: step.ask });
      result = input.result;
  }
  if (step.photo === 'always' && !input.evidenceId) throw invalid('this step needs a photo', { ask: step.ask });

  if (input.evidenceId) {
    await withActor(ctx.db, actorOf(ctx), async (tx) => {
      const ev = await one<{ project_id: string }>(tx, 'select project_id from evidence where id = $1', [input.evidenceId]);
      if (!ev || ev.project_id !== before.projectId) throw notFound('evidence');
    });
  }

  // A failed step becomes a draft of the configured type (same id on a retry).
  let createdRecordId: string | null = null;
  let missing: string[] = [];
  if (result === 'fail' && step.on_fail) {
    const answersSoFar = before.steps.filter((s) => s.id === step.id && s.result).length;
    const clientId = stableId('checklist', before.id, step.id, String(answersSoFar), input.evidenceId ?? '');
    const measured = value !== null ? ` (measured ${value}${step.unit ? ` ${step.unit}` : ''})` : '';
    const draft = await createDraft(ctx, {
      clientId, projectId: before.projectId, type: step.on_fail.create, origin: 'crew_identified', locationSource: 'voice_confirmed',
      locationId: before.locationId, assetId: before.assetId ?? undefined,
      description: `${before.title} failed: ${step.text}${measured}${input.note ? `. ${input.note}` : ''}`,
      evidenceIds: input.evidenceId ? [input.evidenceId] : [],
    });
    createdRecordId = (draft.record as { id: string }).id;
    missing = draft.missingFields;
  }

  await withActor(ctx.db, actorOf(ctx), async (tx) => {
    const run = await one<{ status: string }>(tx, 'select status from checklist_runs where id = $1 for update', [before.id]);
    if (run?.status === 'completed' && !input.stepId) throw new AppError('CONFLICT', 'this checklist is already complete');
    await tx.query(
      `insert into checklist_answers (run_id, step_id, result, value, note, evidence_id, record_id, answered_by, actor_type)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [before.id, step.id, result, value, input.note?.trim() || null, input.evidenceId ?? null, createdRecordId, ctx.userId, ctx.actorType]);
    const [{ answered }] = await tx.query<{ answered: number }>(
      'select count(distinct step_id)::int as answered from checklist_answers where run_id = $1', [before.id]);
    if (answered >= before.steps.length && run?.status !== 'completed') {
      await tx.query(`update checklist_runs set status = 'completed', completed_at = now() where id = $1`, [before.id]);
    }
  });

  const run = await getRun(ctx, { runId: before.id });
  return { run, step: run.steps.find((s) => s.id === step.id)!, createdRecordId, missing };
}

/** Checklists of a project for the dashboard: open ones first, newest first. */
export async function listRuns(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const rows = await tx.query<RunRow & { done: number; fails: number; last_answer: string | null }>(
      `${RUN_SQL.replace('select r.*', `select r.*,
         (select count(distinct step_id)::int from checklist_answers x where x.run_id = r.id) as done,
         (select count(*)::int from (select distinct on (step_id) result from checklist_answers x where x.run_id = r.id order by step_id, answered_at desc, id desc) l where l.result = 'fail') as fails,
         (select max(answered_at) from checklist_answers x where x.run_id = r.id) as last_answer`)}
        where r.project_id = $1 order by (r.status = 'in_progress') desc, coalesce(r.completed_at, r.started_at) desc`, [input.projectId]);
    const paths = await locationPaths(tx, [...new Set(rows.map((r) => r.location_id))]);
    return {
      runs: rows.map((r) => ({
        id: r.id, title: r.definition.title, status: r.status, assetTag: r.asset_tag, locationPath: paths.get(r.location_id) ?? '',
        startedBy: r.started_by_name, startedAt: r.started_at, completedAt: r.completed_at, lastAnswer: r.last_answer,
        progress: { done: r.done, total: r.definition.steps.length }, fails: r.fails,
      })),
    };
  });
}

function stableId(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
