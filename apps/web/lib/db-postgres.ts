import postgres from 'postgres';
import type { Db, Queryable } from './db';

/**
 * Postgres client for Supabase. Use the transaction pooler URL (port 6543)
 * on Vercel; prepared statements are off because the pooler does not keep them.
 */
export function createPostgresDb(url: string): Db {
  const sql = postgres(url, { prepare: false, max: 5, idle_timeout: 20 });
  const wrap = (s: postgres.Sql | postgres.TransactionSql): Queryable => ({
    query: async (text, params = []) => (await s.unsafe(text, params as postgres.ParameterOrJSON<never>[])) as never,
  });
  return {
    ...wrap(sql),
    transaction: (fn) => sql.begin((tx) => fn(wrap(tx))) as never,
  };
}
