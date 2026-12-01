'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { AppError } from '@/lib/errors';
import { accessCookie, ACCESS_COOKIE, authClient, getSession, refreshCookie, REFRESH_COOKIE } from '@/lib/session';
import { DEV_USER_COOKIE, devMode } from '@/lib/dev';
import { relinkRecord, transitionRecord, updateRecord } from '@/lib/services/records';
import { unlinkEvidence } from '@/lib/services/evidence';

export interface FormState { ok: boolean; message: string }

const text = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
};

async function run(fn: () => Promise<unknown>, done: string, recordId?: string): Promise<FormState> {
  const ctx = await getSession();
  if (!ctx) return { ok: false, message: 'Your session ended. Sign in again.' };
  try {
    await fn();
  } catch (e) {
    if (e instanceof AppError) return { ok: false, message: e.message[0].toUpperCase() + e.message.slice(1) + '.' };
    console.error(e);
    return { ok: false, message: 'Something went wrong. Try again.' };
  }
  if (recordId) revalidatePath(`/records/${recordId}`);
  revalidatePath('/p', 'layout');
  return { ok: true, message: done };
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = text(form, 'email');
  const password = form.get('password');
  if (!email || typeof password !== 'string' || !password) return { ok: false, message: 'Enter your email and password.' };
  const { data, error } = await authClient().auth.signInWithPassword({ email, password });
  if (error || !data.session) return { ok: false, message: 'Wrong email or password.' };
  const jar = await cookies();
  jar.set(accessCookie(data.session.access_token, data.session.expires_in));
  jar.set(refreshCookie(data.session.refresh_token));
  redirect('/');
}

/** Development only: sign in as a demo user without a password (see lib/dev.ts). */
export async function devSignIn(form: FormData) {
  if (!devMode()) redirect('/login');
  const id = text(form, 'userId');
  if (id) (await cookies()).set({ name: DEV_USER_COOKIE, value: id, path: '/', httpOnly: true, sameSite: 'lax' });
  redirect('/');
}

export async function signOut() {
  const jar = await cookies();
  for (const name of [ACCESS_COOKIE, REFRESH_COOKIE, DEV_USER_COOKIE]) jar.delete(name);
  redirect('/login');
}

/** One workflow decision. The inputs it needs come from the workflow config. */
export async function decide(_prev: FormState, form: FormData): Promise<FormState> {
  const recordId = text(form, 'recordId')!;
  const event = text(form, 'event')!;
  const ctx = await getSession();
  return run(() => transitionRecord(ctx!, {
    recordId, event,
    reason: text(form, 'reason'), instruction: text(form, 'instruction'),
    ownerId: text(form, 'owner_id'), dueDate: text(form, 'due_date'), assignedTo: text(form, 'assignedTo'),
  }), 'Saved.', recordId);
}

export async function editRecord(_prev: FormState, form: FormData): Promise<FormState> {
  const recordId = text(form, 'recordId')!;
  const ctx = await getSession();
  return run(() => updateRecord(ctx!, { recordId, description: text(form, 'description') ?? null }), 'Description saved.', recordId);
}

export async function relink(_prev: FormState, form: FormData): Promise<FormState> {
  const recordId = text(form, 'recordId')!;
  const assetId = text(form, 'assetId');
  const ctx = await getSession();
  return run(() => relinkRecord(ctx!, { recordId, assetId: assetId === 'none' ? null : assetId }), 'Moved. The old link is kept in History.', recordId);
}

export async function acceptSuggestion(_prev: FormState, form: FormData): Promise<FormState> {
  const recordId = text(form, 'recordId')!;
  const ctx = await getSession();
  return run(() => updateRecord(ctx!, { recordId, acceptAiSuggestion: true }), 'Accepted.', recordId);
}

export async function removeEvidence(_prev: FormState, form: FormData): Promise<FormState> {
  const recordId = text(form, 'recordId')!;
  const evidenceId = text(form, 'evidenceId')!;
  const ctx = await getSession();
  return run(() => unlinkEvidence(ctx!, { recordId, evidenceId }), 'Removed from the record. The file is kept.', recordId);
}
