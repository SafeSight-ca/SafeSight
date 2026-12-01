'use server';

import { revalidatePath } from 'next/cache';
import { AppError } from '@/lib/errors';
import { getSession } from '@/lib/session';
import { saveChecklist, saveWorkflow } from '@/lib/services/definitions';

export type SaveResult = { ok: true; name: string; version: number } | { ok: false; problems: string[] };

async function run(projectId: string, fn: (ctx: NonNullable<Awaited<ReturnType<typeof getSession>>>) => Promise<{ name: string; version: number }>): Promise<SaveResult> {
  try {
    const ctx = await getSession();
    if (!ctx) return { ok: false, problems: ['Your session ended. Sign in again.'] };
    const out = await fn(ctx);
    revalidatePath(`/p/${projectId}/setup`, 'layout');
    return { ok: true, ...out };
  } catch (e) {
    if (e instanceof AppError) {
      const list = (e.details as { problems?: string[] } | undefined)?.problems;
      return { ok: false, problems: list?.length ? list : [e.message[0].toUpperCase() + e.message.slice(1) + '.'] };
    }
    console.error('save definition failed', e);
    return { ok: false, problems: ['Something went wrong. Try again.'] };
  }
}

export async function saveChecklistAction(projectId: string, definition: unknown, note: string) {
  return run(projectId, (ctx) => saveChecklist(ctx, { projectId, definition, note }));
}

export async function saveWorkflowAction(projectId: string, definition: string, note: string) {
  return run(projectId, (ctx) => saveWorkflow(ctx, { projectId, definition, note }));
}
