import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createClient } from '@supabase/supabase-js';
import type { Ctx } from './context';
import { getAccounts, getDb, getStorage } from './server';
import { DEV_USER_COOKIE, devMode } from './dev';

/** Dashboard session: Supabase tokens in httpOnly cookies (the browser's scripts never see them). */
export const ACCESS_COOKIE = 'ss_at';
export const REFRESH_COOKIE = 'ss_rt';

const secure = process.env.NODE_ENV === 'production';
const base = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' };
export const accessCookie = (value: string, maxAge: number) => ({ name: ACCESS_COOKIE, value, ...base, maxAge });
export const refreshCookie = (value: string) => ({ name: REFRESH_COOKIE, value, ...base, maxAge: 60 * 60 * 24 * 30 });

/** A Supabase client for signing people in (publishable key if set, else the server key). */
export function authClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and a Supabase key must be set');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The signed-in person for this request, or null. Checked once per request. */
export const getSession = cache(async (): Promise<Ctx | null> => {
  const jar = await cookies();
  if (devMode()) {
    const devUser = jar.get(DEV_USER_COOKIE)?.value;
    if (devUser) return { db: getDb(), userId: devUser, actorType: 'user', storage: getStorage(), accounts: getAccounts() };
  }
  const token = jar.get(ACCESS_COOKIE)?.value;
  if (!token) return null;
  const { data, error } = await authClient().auth.getUser(token);
  if (error || !data.user) return null;
  return { db: getDb(), userId: data.user.id, actorType: 'user', storage: getStorage(), accounts: getAccounts() };
});

/** For pages: the session, or a redirect to the sign-in page. */
export async function requireSession(): Promise<Ctx> {
  const ctx = await getSession();
  if (!ctx) redirect('/login');
  return ctx;
}
