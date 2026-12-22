'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { acceptSuggestion, dismissSuggestion, type DismissReason } from '@/lib/services/hazards';

type Out = { ok: true; recordId?: string } | { ok: false; message: string };
const fail = (e: unknown): Out => {
  if (e instanceof AppError) return { ok: false, message: e.message };
  console.error(e);
  return { ok: false, message: 'Something went wrong. Try again.' };
};

export async function acceptAction(projectId: string, input: { suggestionId: string; locationId?: string; riskLevel?: 'low' | 'medium' | 'high'; description?: string }): Promise<Out> {
  const ctx = await getSession();
  if (!ctx) return { ok: false, message: 'Sign in again.' };
  try {
    const out = await acceptSuggestion(ctx, input);
    revalidatePath(`/p/${projectId}/ai`);
    return { ok: true, recordId: out.recordId };
  } catch (e) { return fail(e); }
}

export async function dismissAction(projectId: string, input: { suggestionId: string; reason: DismissReason; note?: string }): Promise<Out> {
  const ctx = await getSession();
  if (!ctx) return { ok: false, message: 'Sign in again.' };
  try {
    await dismissSuggestion(ctx, input);
    revalidatePath(`/p/${projectId}/ai`);
    return { ok: true };
  } catch (e) { return fail(e); }
}
