import type { Queryable } from '../db';
import { roleIn, type Ctx } from '../context';
import { AppError, invalid, notAllowed } from '../errors';
import { hazardAccuracy, WATCH_GATE, type HazardSuggestionRow } from './hazards';

/**
 * Watch mode (hazard step 5): Safi also speaks up on her own after a photo ("I also see
 * a possible open edge. Add it?"). An admin allows it per project; each person turns it
 * on or off for themselves (by voice or on the phone). Every change is logged.
 * It is on for a person only while it is allowed on the project AND they turned it on.
 */

export interface WatchStatus {
  /** Allowed on this project by an admin. */
  allowed: boolean;
  /** This person's own switch. */
  mine: boolean;
  /** What counts: allowed and switched on. */
  on: boolean;
}

/** Before migration 0010/0012 has run, Watch mode is simply off. */
const missing = (e: unknown) => ['42P01', '42703'].includes((e as { code?: string } | null)?.code ?? '');

export async function watchStatus(db: Queryable, projectId: string, userId: string): Promise<WatchStatus> {
  const [r] = await db.query<{ allowed: boolean; mine: boolean | null }>(
    `select p.watch_mode_allowed as allowed, m.watch_mode as mine
       from projects p left join project_members m on m.project_id = p.id and m.user_id = $2
      where p.id = $1`, [projectId, userId]).catch((e): { allowed: boolean; mine: boolean | null }[] => { if (missing(e)) return []; throw e; });
  const allowed = !!r?.allowed, mine = !!r?.mine;
  return { allowed, mine, on: allowed && mine };
}

/** "Safi, watch mode on/off", or the switch on the phone. Works for every project member. */
export async function setMyWatchMode(ctx: Ctx, input: { projectId: string; on: boolean }): Promise<WatchStatus> {
  if (typeof input.on !== 'boolean') throw invalid('choose on or off');
  await roleIn(ctx.db, input.projectId, ctx.userId);
  const now = await watchStatus(ctx.db, input.projectId, ctx.userId);
  if (input.on && !now.allowed) throw notAllowed('Watch mode is not allowed on this project yet. A project admin decides.');
  if (now.mine === input.on) return now;
  await ctx.db.transaction(async (tx) => {
    await tx.query('update project_members set watch_mode = $3 where project_id = $1 and user_id = $2', [input.projectId, ctx.userId, input.on]);
    await tx.query('insert into watch_mode_log (project_id, user_id, turned_on, changed_by) values ($1, $2, $3, $2)', [input.projectId, ctx.userId, input.on]);
  });
  return { allowed: now.allowed, mine: input.on, on: now.allowed && input.on };
}

/** Has any model passed the Watch mode gate on this project (enough decided suggestions, right often enough)? */
export async function watchGate(ctx: Ctx, projectId: string) {
  const { models } = await hazardAccuracy(ctx, { projectId });
  const rows = models.map((m) => {
    const decided = m.accepted + m.dismissed;
    return { model: m.model, level: m.level, decided, right: decided ? m.accepted / decided : 0 };
  });
  const passing = rows.filter((r) => r.decided >= WATCH_GATE.decided && r.right >= WATCH_GATE.right);
  return { passed: passing.length > 0, models: rows, gate: WATCH_GATE };
}

/**
 * Admins only, and only a person (never Safi). Allowing it before any model passed the
 * gate needs `beforeGate: true` (a test, chosen on purpose); it is logged as such.
 * Stopping it also turns it off for everyone, so nobody thinks Safi is watching when she is not.
 */
export async function setWatchAllowed(ctx: Ctx, input: { projectId: string; allowed: boolean; beforeGate?: boolean }) {
  if (ctx.actorType === 'ai') throw notAllowed('only a person can allow or stop Watch mode');
  if (typeof input.allowed !== 'boolean') throw invalid('choose allowed or not');
  if ((await roleIn(ctx.db, input.projectId, ctx.userId)) !== 'admin') throw notAllowed('only an admin can allow Watch mode');
  let beforeGate = false;
  if (input.allowed) {
    const { passed } = await watchGate(ctx, input.projectId);
    if (!passed && !input.beforeGate) {
      throw new AppError('CONFLICT', `No AI model has passed the Watch mode gate yet (${WATCH_GATE.decided} suggestions decided, ${Math.round(WATCH_GATE.right * 100)}% right). Tick "allow it as a test" to allow it anyway.`);
    }
    beforeGate = !passed;
  }
  await ctx.db.transaction(async (tx) => {
    await tx.query('update projects set watch_mode_allowed = $2 where id = $1', [input.projectId, input.allowed]);
    await tx.query('insert into watch_mode_project_log (project_id, allowed, before_gate, changed_by) values ($1, $2, $3, $4)',
      [input.projectId, input.allowed, beforeGate, ctx.userId]);
    if (!input.allowed) {
      const off = await tx.query<{ user_id: string }>(
        'update project_members set watch_mode = false where project_id = $1 and watch_mode returning user_id', [input.projectId]);
      for (const m of off) {
        await tx.query('insert into watch_mode_log (project_id, user_id, turned_on, changed_by) values ($1, $2, false, $3)', [input.projectId, m.user_id, ctx.userId]);
      }
    }
  });
  return { allowed: input.allowed, beforeGate };
}

/** For Setup > AI models: the setting, the gate, who has it on now, and the latest changes. */
export async function watchOverview(ctx: Ctx, input: { projectId: string }) {
  const role = await roleIn(ctx.db, input.projectId, ctx.userId);
  if (role !== 'admin' && role !== 'reviewer') throw notAllowed('Watch mode settings are for supervisors and admins');
  const [p] = await ctx.db.query<{ allowed: boolean }>('select watch_mode_allowed as allowed from projects where id = $1', [input.projectId]);
  const gate = await watchGate(ctx, input.projectId);
  const onNow = await ctx.db.query<{ name: string | null; since: string | null }>(
    `select pr.name, (select max(created_at) from watch_mode_log l where l.project_id = m.project_id and l.user_id = m.user_id and l.turned_on) as since
       from project_members m join profiles pr on pr.id = m.user_id
      where m.project_id = $1 and m.watch_mode order by pr.name`, [input.projectId]);
  const changes = await ctx.db.query<{ at: string; who: string | null; by: string | null; what: string }>(
    `select * from (
       select l.created_at as at, u.name as who, b.name as by, case when l.turned_on then 'turned on' else 'turned off' end as what
         from watch_mode_log l join profiles u on u.id = l.user_id left join profiles b on b.id = l.changed_by
        where l.project_id = $1
       union all
       select l.created_at, null, b.name, case when l.allowed then (case when l.before_gate then 'allowed as a test' else 'allowed' end) else 'stopped' end
         from watch_mode_project_log l left join profiles b on b.id = l.changed_by
        where l.project_id = $1
     ) x order by at desc limit 20`, [input.projectId]);
  return { canEdit: role === 'admin', allowed: !!p?.allowed, gate, onNow: onNow.map((r) => ({ name: r.name ?? 'Someone', since: r.since })), changes };
}

const RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };

/**
 * Which one finding (if any) Safi mentions after a photo in Watch mode. Rules ("don't nag"):
 * at most one per photo; only medium or high risk; not the hazard the worker is already
 * reporting; and when this person said no to most of the last ones, only high risk.
 */
export async function watchPick(ctx: Ctx, input: { projectId: string; found: HazardSuggestionRow[]; skipTypes?: string[] }) {
  const skip = new Set(input.skipTypes ?? []);
  let pool = input.found.filter((s) => s.status === 'new' && RANK[s.risk_level] >= 1 && !skip.has(s.hazard_type));
  if (!pool.length) return null;
  const recent = await ctx.db.query<{ said_no: boolean }>(
    `select status = 'dismissed' as said_no from hazard_suggestions
      where project_id = $1 and decided_by = $2 and decided_at > now() - interval '7 days'
        and (status = 'accepted' or dismiss_reason like 'crew%')
      order by decided_at desc limit 6`, [input.projectId, ctx.userId]);
  const noisy = recent.length >= 4 && recent.filter((r) => r.said_no).length >= Math.ceil(recent.length * 2 / 3);
  if (noisy) pool = pool.filter((s) => s.risk_level === 'high');
  pool.sort((a, b) => (RANK[b.risk_level] - RANK[a.risk_level]) || ((b.certainty === 'likely' ? 1 : 0) - (a.certainty === 'likely' ? 1 : 0)));
  return pool[0] ?? null;
}

/** The phone asks for its own mode (to show "Safety watch: On/Off"). */
export async function myWatchMode(ctx: Ctx, input: { projectId: string }): Promise<WatchStatus> {
  await roleIn(ctx.db, input.projectId, ctx.userId);
  return watchStatus(ctx.db, input.projectId, ctx.userId);
}
