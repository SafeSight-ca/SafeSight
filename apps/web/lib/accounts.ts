/**
 * Sign-in accounts for people added on the People page. In production these are
 * Supabase Auth users (made with the service key, email already confirmed, a
 * temporary password shown once to the admin). In development without Supabase,
 * and in tests, a local stand-in keeps everything in the database.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { Queryable } from './db';
import { AppError } from './errors';

export interface Accounts {
  /** An account for this email: the existing one, or a new one with a temporary password. */
  ensure(email: string, tx: Queryable): Promise<{ userId: string; tempPassword: string | null }>;
  /** A new temporary password for an existing account. */
  resetPassword(userId: string): Promise<string>;
  /** The person sets their own password. */
  setPassword(userId: string, password: string): Promise<void>;
}

export const tempPassword = () => `${randomBytes(9).toString('base64url')}-${randomBytes(3).toString('hex')}`;

/** Accounts in Supabase Auth. */
export function supabaseAccounts(admin: () => import('@supabase/supabase-js').SupabaseClient): Accounts {
  async function findByEmail(email: string): Promise<string | null> {
    for (let page = 1; page <= 20; page++) {
      const { data, error } = await admin().auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw new AppError('CONFLICT', `could not look up accounts: ${error.message}`);
      const hit = data.users.find((u) => u.email?.toLowerCase() === email);
      if (hit) return hit.id;
      if (data.users.length < 200) break;
    }
    return null;
  }
  return {
    async ensure(email) {
      const password = tempPassword();
      const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true });
      if (!error && data.user) return { userId: data.user.id, tempPassword: password };
      const existing = await findByEmail(email);
      if (existing) return { userId: existing, tempPassword: null };
      throw new AppError('CONFLICT', `could not make an account for ${email}: ${error?.message ?? 'unknown error'}`);
    },
    async resetPassword(userId) {
      const password = tempPassword();
      const { error } = await admin().auth.admin.updateUserById(userId, { password });
      if (error) throw new AppError('CONFLICT', `could not reset the password: ${error.message}`);
      return password;
    },
    async setPassword(userId, password) {
      const { error } = await admin().auth.admin.updateUserById(userId, { password });
      if (error) throw new AppError('INVALID', error.message);
    },
  };
}

/** Development and tests: accounts are rows in the local auth.users stand-in. Passwords are not checked. */
export function localAccounts(): Accounts {
  return {
    async ensure(email, tx) {
      const [p] = await tx.query<{ id: string }>('select id from profiles where lower(email) = $1', [email]);
      if (p) return { userId: p.id, tempPassword: null };
      const id = randomUUID();
      await tx.query('insert into auth.users (id) values ($1)', [id]);
      return { userId: id, tempPassword: tempPassword() };
    },
    async resetPassword() { return tempPassword(); },
    async setPassword() { /* nothing to store locally */ },
  };
}
