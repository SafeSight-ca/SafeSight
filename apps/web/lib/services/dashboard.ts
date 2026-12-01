import { withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';
import { isReviewer } from '../workflow';
import { locationPaths } from './places';

/** People in the project (for "assign to" and for names in History). */
export async function listMembers(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const members = await tx.query<{ id: string; name: string; role: string }>(
      `select p.id, p.name, m.role::text as role
         from project_members m join profiles p on p.id = m.user_id
        where m.project_id = $1 order by p.name`,
      [input.projectId],
    );
    return { members };
  });
}

export interface ActionRow {
  id: string; record_id: string; owner_id: string; owner_name: string | null; instruction: string | null;
  due_date: string | Date | null; status: string; created_at: string; completed_at: string | null; overdue: boolean;
  description: string | null; work_status: string; location_id: string; asset_tag: string | null; status_label: string;
}

/** Action tracker: who needs to act, and what is overdue. Reviewers see all; others see their own. */
export async function listActions(ctx: Ctx, input: { projectId: string; status?: 'open' | 'completed' | 'all' }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const status = input.status ?? 'open';
    const rows = await tx.query<ActionRow>(
      `select x.id, x.record_id, x.owner_id, o.name as owner_name, x.instruction, x.due_date, x.status, x.created_at, x.completed_at,
              (x.status = 'open' and x.due_date is not null and x.due_date < current_date) as overdue,
              r.description, r.work_status, r.location_id, a.tag as asset_tag,
              w.definition->'statuses'->r.work_status->>'label' as status_label
         from actions x
         join records r on r.id = x.record_id
         join workflow_definitions w on w.id = r.workflow_definition_id
         left join profiles o on o.id = x.owner_id
         left join assets a on a.id = r.asset_id
        where r.project_id = $1
          and ($2 = 'all' or x.status = $2)
          and ($3 or x.owner_id = $4)
        order by (x.status = 'open' and x.due_date < current_date) desc, x.due_date nulls last, x.created_at`,
      [input.projectId, status, isReviewer(role), ctx.userId],
    );
    const paths = await locationPaths(tx, [...new Set(rows.map((r) => r.location_id))]);
    return { actions: rows.map((r) => ({ ...r, location_path: paths.get(r.location_id) })) };
  });
}

/** Shift summary: every History event since a time, grouped by record (latest first). */
export async function shiftSummary(ctx: Ctx, input: { projectId: string; sinceHours?: number }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const hours = Math.min(Math.max(input.sinceHours ?? 12, 1), 24 * 14);
    const events = await tx.query(
      `select h.id, h.record_id, h.event, h.actor_type, h.by_user, p.name as by_name, h.at, h.details,
              r.description, r.work_status, r.location_id, a.tag as asset_tag,
              w.definition->'statuses'->r.work_status->>'label' as status_label
         from history h
         join records r on r.id = h.record_id
         join workflow_definitions w on w.id = r.workflow_definition_id
         left join profiles p on p.id = h.by_user
         left join assets a on a.id = r.asset_id
        where r.project_id = $1
          and h.at >= now() - make_interval(hours => $2::int)
          and ($3 <> 'assignee' or r.created_by = $4
               or exists (select 1 from actions x where x.record_id = r.id and x.owner_id = $4))
        order by h.at desc, h.id desc
        limit 1000`,
      [input.projectId, hours, role, ctx.userId],
    );
    const paths = await locationPaths(tx, [...new Set(events.map((e) => e.location_id as string))]);
    const byRecord = new Map<string, { record_id: string; asset_tag: string | null; description: string | null; status_label: string; location_path?: string; events: typeof events }>();
    for (const e of events) {
      let g = byRecord.get(e.record_id);
      if (!g) {
        g = { record_id: e.record_id, asset_tag: e.asset_tag, description: e.description, status_label: e.status_label, location_path: paths.get(e.location_id), events: [] };
        byRecord.set(e.record_id, g);
      }
      g.events.push(e);
    }
    return { sinceHours: hours, totalEvents: events.length, records: [...byRecord.values()] };
  });
}

/** Open record counts per location and per asset, for the locations view. */
export async function openCounts(ctx: Ctx, input: { projectId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const rows = await tx.query<{ location_id: string; asset_id: string | null; n: number }>(
      `select r.location_id, r.asset_id, count(*)::int as n
         from records r join workflow_definitions w on w.id = r.workflow_definition_id
        where r.project_id = $1 and w.definition->'statuses'->r.work_status->>'phase' in ('initial', 'active')
        group by 1, 2`,
      [input.projectId],
    );
    const byLocation: Record<string, number> = {};
    const byAsset: Record<string, number> = {};
    for (const r of rows) {
      byLocation[r.location_id] = (byLocation[r.location_id] ?? 0) + r.n;
      if (r.asset_id) byAsset[r.asset_id] = (byAsset[r.asset_id] ?? 0) + r.n;
    }
    return { byLocation, byAsset };
  });
}

