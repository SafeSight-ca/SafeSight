'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/session';
import { markAlertsRead, setAlertEmails } from '@/lib/services/alerts';

export async function markAllAlertsRead() {
  const ctx = await getSession();
  if (!ctx) return;
  await markAlertsRead(ctx);
  revalidatePath('/', 'layout');
}

export async function setAlertEmailsAction(on: boolean): Promise<{ ok: boolean }> {
  const ctx = await getSession();
  if (!ctx) return { ok: false };
  await setAlertEmails(ctx, { on });
  revalidatePath('/account');
  return { ok: true };
}
