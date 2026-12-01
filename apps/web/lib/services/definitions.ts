/**
 * Changing workflows and checklists from the dashboard. A save never changes a
 * version: it adds the next one, checked by the same rules as `npm run check`
 * (packages/tools/src/config-check.js). Records and checklist runs keep the
 * version they started with; new ones use the latest.
 */
import { checkChecklist, checkWorkflow } from '@safesight/tools/config-check';
import { one, withActor, type Queryable } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed } from '../errors';
import type { WorkflowDefinition } from '../workflow';
import type { ChecklistDefinition } from './checklists';

/** Who may change the rules. */
const EDITORS = new Set(['reviewer', 'admin']);

export interface VersionRow { version: number; created_at: string; created_by: string | null; note: string | null }

async function editor(tx: Queryable, projectId: string, userId: string) {
  const role = await roleIn(tx, projectId, userId);
  return { role, canEdit: EDITORS.has(role) };
}

async function latestWorkflows(tx: Queryable, projectId: string) {
  const rows = await tx.query<{ workflow_type: string; definition: WorkflowDefinition }>(
    `select distinct on (workflow_type) workflow_type, definition from workflow_definitions where project_id = $1 order by workflow_type, version desc`, [projectId]);
  return Object.fromEntries(rows.map((r) => [r.workflow_type, r.definition]));
}

/** Every workflow and checklist of a project: the latest version of each and its history. */
export async function listDefinitions(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const { canEdit } = await editor(tx, input.projectId, ctx.userId);
    const wf = await tx.query<{ name: string; version: number; definition: WorkflowDefinition; created_at: string; by: string | null; note: string | null }>(
      `select w.workflow_type as name, w.version, w.definition, w.created_at, p.name as by, w.note
         from workflow_definitions w left join profiles p on p.id = w.created_by where w.project_id = $1 order by 1, 2 desc`, [input.projectId]);
    const cl = await tx.query<{ name: string; version: number; definition: ChecklistDefinition; created_at: string; by: string | null; note: string | null }>(
      `select c.checklist as name, c.version, c.definition, c.created_at, p.name as by, c.note
         from checklist_templates c left join profiles p on p.id = c.created_by where c.project_id = $1 order by 1, 2 desc`, [input.projectId]);
    const group = <T extends { name: string }>(rows: T[]) => [...new Map(rows.map((r) => [r.name, rows.filter((x) => x.name === r.name)])).values()];
    return {
      canEdit,
      workflows: group(wf).map((v) => ({ name: v[0].name, title: v[0].definition.title, latest: v[0], versions: v })),
      checklists: group(cl).map((v) => ({ name: v[0].name, title: v[0].definition.title, latest: v[0], versions: v })),
    };
  });
}

/** One workflow (latest, or a given version) and the record types, for the editor. */
export async function getWorkflowDefinition(ctx: Ctx, input: { projectId: string; name: string; version?: number }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const { canEdit } = await editor(tx, input.projectId, ctx.userId);
    const row = await one<{ version: number; definition: WorkflowDefinition }>(tx,
      `select version, definition from workflow_definitions where project_id = $1 and workflow_type = $2 ${input.version ? 'and version = $3' : ''} order by version desc limit 1`,
      input.version ? [input.projectId, input.name, input.version] : [input.projectId, input.name]);
    const [{ n }] = await tx.query<{ n: number }>(
      `select count(*)::int as n from records r join workflow_definitions w on w.id = r.workflow_definition_id where w.project_id = $1 and w.workflow_type = $2`, [input.projectId, input.name]);
    return { canEdit, row, recordsUsingIt: n };
  });
}

/** One checklist (latest, or a given version) with the record types a failed step can create. */
export async function getChecklistDefinition(ctx: Ctx, input: { projectId: string; name?: string; version?: number }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const { canEdit } = await editor(tx, input.projectId, ctx.userId);
    const row = input.name ? await one<{ version: number; definition: ChecklistDefinition }>(tx,
      `select version, definition from checklist_templates where project_id = $1 and checklist = $2 ${input.version ? 'and version = $3' : ''} order by version desc limit 1`,
      input.version ? [input.projectId, input.name, input.version] : [input.projectId, input.name]) : null;
    const workflows = await latestWorkflows(tx, input.projectId);
    const assetTypes = (await tx.query<{ type: string }>('select distinct type from assets where project_id = $1 order by 1', [input.projectId])).map((r) => r.type);
    return {
      canEdit, row, assetTypes,
      recordTypes: Object.entries(workflows).map(([type, d]) => ({
        type, title: d.title,
        choiceFields: Object.entries(d.fields ?? {}).filter(([, f]) => f.type === 'choice').map(([key, f]) => ({ key, label: f.label, options: f.options ?? [], optionLabels: f.option_labels ?? {} })),
      })),
    };
  });
}

function parse(json: unknown): Record<string, unknown> {
  if (typeof json !== 'string') {
    if (!json || typeof json !== 'object' || Array.isArray(json)) throw invalid('the definition must be a JSON object');
    return json as Record<string, unknown>;
  }
  try { return JSON.parse(json); } catch (e) { throw invalid(`this is not valid JSON: ${(e as Error).message}`); }
}

/**
 * Saves a workflow as its next version. `definition.version` is ignored: the next
 * number is taken. Refused with every problem listed if a rule is broken.
 */
export async function saveWorkflow(ctx: Ctx, input: { projectId: string; definition: unknown; note?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const { canEdit } = await editor(tx, input.projectId, ctx.userId);
    if (!canEdit) throw notAllowed('only a reviewer or admin can change workflows');
    const def = parse(input.definition);
    const name = String(def.workflow ?? '');
    const [{ next }] = await tx.query<{ next: number }>(
      'select coalesce(max(version), 0) + 1 as next from workflow_definitions where project_id = $1 and workflow_type = $2', [input.projectId, name]);
    const clean: Record<string, unknown> = { ...def, version: next };
    delete clean.$schema;
    const problems = checkWorkflow(clean);
    if (problems.length) throw new AppError('INVALID', problems[0], { problems });
    await tx.query(`insert into workflow_definitions (project_id, workflow_type, version, definition, created_by, note) values ($1, $2, $3, $4::text::jsonb, $5, $6)`,
      [input.projectId, name, next, JSON.stringify(clean), ctx.userId, input.note?.trim() || null]);
    return { name, version: next };
  });
}

/** Saves a checklist as its next version (or version 1 of a new checklist). */
export async function saveChecklist(ctx: Ctx, input: { projectId: string; definition: unknown; note?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const { canEdit } = await editor(tx, input.projectId, ctx.userId);
    if (!canEdit) throw notAllowed('only a reviewer or admin can change checklists');
    const def = parse(input.definition);
    const name = String(def.checklist ?? '');
    const [{ next }] = await tx.query<{ next: number }>(
      'select coalesce(max(version), 0) + 1 as next from checklist_templates where project_id = $1 and checklist = $2', [input.projectId, name]);
    const clean: Record<string, unknown> = { ...def, version: next };
    delete clean.$schema;
    const problems = checkChecklist(clean, await latestWorkflows(tx, input.projectId));
    if (problems.length) throw new AppError('INVALID', problems[0], { problems });
    await tx.query(`insert into checklist_templates (project_id, checklist, version, definition, created_by, note) values ($1, $2, $3, $4::text::jsonb, $5, $6)`,
      [input.projectId, name, next, JSON.stringify(clean), ctx.userId, input.note?.trim() || null]);
    return { name, version: next };
  });
}
