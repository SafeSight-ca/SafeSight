'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { dismissOfflineCapture, fileOfflineCapture } from '@/lib/services/offline';

type Out = { ok: true; recordId?: string } | { ok: false; message: string };
const fail = (e: unknown): Out => {
  if (e instanceof AppError) return { ok: false, message: e.message.charAt(0).toUpperCase() + e.message.slice(1) };
  console.error(e);
  return { ok: false, message: 'Something went wrong. Try again.' };
};

export async function fileCaptureAction(projectId: string, input: { captureId: string; type: string; locationId: string; assetId?: string; description?: string }): Promise<Out> {
  const ctx = await getSession();
  if (!ctx) return { ok: false, message: 'Sign in again.' };
  try {
    const out = await fileOfflineCapture(ctx, input);
    revalidatePath(`/p/${projectId}/offline`);
    return { ok: true, recordId: out.recordId };
  } catch (e) { return fail(e); }
}

export async function dismissCaptureAction(projectId: string, input: { captureId: string; reason?: string }): Promise<Out> {
  const ctx = await getSession();
  if (!ctx) return { ok: false, message: 'Sign in again.' };
  try {
    await dismissOfflineCapture(ctx, input);
    revalidatePath(`/p/${projectId}/offline`);
    return { ok: true };
  } catch (e) { return fail(e); }
}
