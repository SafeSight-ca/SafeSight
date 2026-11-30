import { withActor } from '../db';
import { actorOf, roleIn, type Ctx } from '../context';

/**
 * Agent tool get_my_tasks: "What do I need to do here?"
 * Open actions I own and photo requests sent to me, optionally for one room.
 */
export async function getMyTasks(ctx: Ctx, input: { projectId: string; locationId?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    const actions = await tx.query(
      `select x.id as action_id, x.record_id, x.instruction, x.due_date, r.location_id, r.description, a.tag as asset_tag,
              (x.due_date is not null and x.due_date < current_date) as overdue
         from actions x join records r on r.id = x.record_id left join assets a on a.id = r.asset_id
        where r.project_id = $1 and x.owner_id = $2 and x.status = 'open'
          and ($3::uuid is null or r.location_id = $3)
        order by x.due_date nulls last, x.created_at`,
      [input.projectId, ctx.userId, input.locationId ?? null],
    );
    const evidenceRequests = await tx.query(
      `select q.id as request_id, q.record_id, q.instruction, q.created_at, r.location_id, r.description, a.tag as asset_tag
         from evidence_requests q join records r on r.id = q.record_id left join assets a on a.id = r.asset_id
        where r.project_id = $1 and q.assigned_to = $2 and q.status = 'pending'
          and ($3::uuid is null or r.location_id = $3)
        order by q.created_at`,
      [input.projectId, ctx.userId, input.locationId ?? null],
    );
    return { actions, evidenceRequests };
  });
}
