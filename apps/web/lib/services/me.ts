import { withActor } from '../db';
import { actorOf, type Ctx } from '../context';

/** Who is signed in and which projects they can use, with their role in each. */
export async function getMe(ctx: Ctx) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const [profile] = await tx.query('select id, name from profiles where id = $1', [ctx.userId]);
    const projects = await tx.query(
      `select p.id, p.name, m.role::text as role, p.settings
         from project_members m join projects p on p.id = m.project_id
        where m.user_id = $1 order by p.name`,
      [ctx.userId],
    );
    return { user: profile ?? { id: ctx.userId, name: null }, projects };
  });
}
