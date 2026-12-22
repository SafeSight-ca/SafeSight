import type { Queryable } from '../db';
import { roleIn, type Ctx } from '../context';
import { invalid, notAllowed } from '../errors';
import { APP_MODEL, catalogByKey, HAZARD_CATALOG } from '../hazards/catalog';
import { hazardModels } from '../hazards/models';

/** Which hazard models check new photos in a project (Setup > AI models). */

/** Before migration 0011 has run, every model keeps its default. */
const tableMissing = (e: unknown) => (e as { code?: string } | null)?.code === '42P01';

const orNone = <T>(rows: Promise<T[]>) => rows.catch((e): T[] => { if (tableMissing(e)) return []; throw e; });

/** Does this model check new photos in this project? */
export async function modelEnabled(db: Queryable, projectId: string, key: string): Promise<boolean> {
  const fallback = catalogByKey(key)?.defaultOn ?? true;
  const [r] = await orNone(db.query<{ enabled: boolean }>('select enabled from hazard_model_settings where project_id = $1 and model_key = $2', [projectId, key]));
  return r?.enabled ?? fallback;
}

/** Is the app's own check (Claude) on: in the settings (HAZARD_CHECKS) and for this project? */
export async function appChecksOn(db: Queryable, projectId: string): Promise<boolean> {
  return !!hazardModels().fast && modelEnabled(db, projectId, APP_MODEL);
}

export async function setModelEnabled(ctx: Ctx, input: { projectId: string; key: string; enabled: boolean }) {
  if (ctx.actorType === 'ai') throw notAllowed('only a person can turn AI models on or off');
  if (!catalogByKey(input.key)) throw invalid('unknown AI model');
  if (typeof input.enabled !== 'boolean') throw invalid('choose on or off');
  if ((await roleIn(ctx.db, input.projectId, ctx.userId)) !== 'admin') throw notAllowed('only an admin can turn AI models on or off');
  await ctx.db.query(
    `insert into hazard_model_settings (project_id, model_key, enabled, updated_by) values ($1, $2, $3, $4)
     on conflict (project_id, model_key) do update set enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`,
    [input.projectId, input.key, input.enabled, ctx.userId]);
}

/** The worker asked for photos or sent a result: the panel shows the Spark as connected. */
export async function workerSeen(db: Queryable, model: string, version: string) {
  await orNone(db.query(
    `insert into hazard_workers (model, model_version) values ($1, $2)
     on conflict (model, model_version) do update set last_seen_at = now()`, [model, version]));
}

/** The worker asks every 5 minutes; a slow photo can take 10. */
const CONNECTED_MINUTES = 20;

export interface ModelStatus {
  key: string; label: string; about: string; runsOn: 'app' | 'spark'; enabled: boolean;
  /** app: is HAZARD_CHECKS on. spark: did the worker call lately (any Spark model). */
  ready: boolean;
  changedBy: string | null; changedAt: string | null;
  photos: number; failed: number; lastCheckAt: string | null; avgSeconds: number | null;
  /** The error, when the newest check failed. */
  lastError: string | null;
}

export async function modelStatuses(ctx: Ctx, input: { projectId: string }): Promise<{ canEdit: boolean; models: ModelStatus[] }> {
  const role = await roleIn(ctx.db, input.projectId, ctx.userId);
  if (role !== 'admin' && role !== 'reviewer') throw notAllowed('AI models are for supervisors and admins');
  const settings = await orNone(ctx.db.query<{ model_key: string; enabled: boolean; updated_at: string; name: string | null }>(
    `select s.model_key, s.enabled, s.updated_at, p.name from hazard_model_settings s left join profiles p on p.id = s.updated_by where s.project_id = $1`, [input.projectId]));
  const [seen] = await orNone(ctx.db.query<{ connected: boolean }>(
    `select coalesce(max(last_seen_at) > now() - make_interval(mins => $1), false) as connected from hazard_workers`, [CONNECTED_MINUTES]));
  // The app's own models have changing names, so everything that is not a known Spark model counts as the app's.
  const spark = HAZARD_CATALOG.filter((m) => m.model).map((m) => m.model as string);
  const checks = await ctx.db.query<{ model: string | null; photos: number; failed: number; last_at: string; avg_ms: number | null; last_error: string | null }>(
    `select case when model = any(string_to_array($2, ',')) then model end as model,
            count(distinct evidence_id) filter (where status = 'done')::int as photos,
            count(*) filter (where status = 'failed')::int as failed,
            max(created_at) as last_at,
            (avg(duration_ms) filter (where status = 'done'))::float8 as avg_ms,
            (array_agg(error order by created_at desc))[1] as last_error
       from hazard_checks where project_id = $1 and (level <> 'deep' or model = any(string_to_array($2, ','))) group by 1`,
    [input.projectId, spark.join(',')]);
  const appReady = !!hazardModels().fast;
  return {
    canEdit: role === 'admin',
    models: HAZARD_CATALOG.map((m) => {
      const s = settings.find((x) => x.model_key === m.key);
      const c = checks.find((x) => x.model === (m.model ?? null));
      return {
        key: m.key, label: m.label, about: m.about, runsOn: m.runsOn, enabled: s?.enabled ?? m.defaultOn,
        ready: m.runsOn === 'app' ? appReady : seen?.connected ?? false,
        changedBy: s?.name ?? null, changedAt: s?.updated_at ?? null,
        photos: c?.photos ?? 0, failed: c?.failed ?? 0, lastCheckAt: c?.last_at ?? null,
        avgSeconds: c?.avg_ms != null ? Math.max(1, Math.round(c.avg_ms / 1000)) : null, lastError: c?.last_error ?? null,
      };
    }),
  };
}
