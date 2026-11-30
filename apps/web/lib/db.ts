/**
 * Database access. Services only see this small interface, so the same code
 * runs on Supabase Postgres (postgres.js) and in tests (PGlite).
 */
export type Row = Record<string, any>;

export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export type ActorType = 'user' | 'ai';

/** Who is acting. An AI agent always acts on behalf of a signed-in user. */
export interface Actor {
  userId: string;
  actorType: ActorType;
}

/**
 * Runs fn in one transaction with the actor set, so the History triggers
 * record who made each change (see supabase/migrations/0002_actor_type.sql).
 */
export function withActor<T>(db: Db, actor: Actor, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(
      `select set_config('app.current_user_id', $1, true), set_config('app.actor_type', $2, true)`,
      [actor.userId, actor.actorType],
    );
    return fn(tx);
  });
}

export async function one<T extends Row>(tx: Queryable, sql: string, params?: unknown[]): Promise<T | undefined> {
  const rows = await tx.query<T>(sql, params);
  return rows[0];
}
