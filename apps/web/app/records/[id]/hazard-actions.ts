'use server';

import { revalidatePath } from 'next/cache';
import { getSession } from '@/lib/session';
import { getRecord } from '@/lib/services/records';
import { checkPhoto } from '@/lib/services/hazards';
import { appChecksOn } from '@/lib/services/hazard-models';
import { isReviewer } from '@/lib/workflow';

/** "Check photos for hazards" on the record page: supervisors only, photos not checked yet. */
export async function checkRecordPhotos(recordId: string): Promise<{ ok: boolean; message: string }> {
  const ctx = await getSession();
  if (!ctx) return { ok: false, message: 'Sign in again.' };
  const data = await getRecord(ctx, { recordId });
  if (!isReviewer(data.role)) return { ok: false, message: 'Only supervisors can run a hazard check.' };
  if (!(await appChecksOn(ctx.db, (data.record as { project_id: string }).project_id))) return { ok: false, message: 'Claude checks are off for this project (Setup, AI models).' };
  const photos = (data.evidence as Array<{ id: string; kind: string; unlinked_at: string | null }>).filter((e) => e.kind === 'photo' && !e.unlinked_at);
  let found = 0, failed = 0, skipped = '';
  for (const p of photos) {
    try {
      const out = await checkPhoto(ctx, { evidenceId: p.id });
      if (out.skipped) skipped = out.skipped;
      if (out.check?.status === 'failed') failed++;
      found += out.suggestions.length;
    } catch (e) {
      console.error('hazard check', e);
      failed++;
    }
  }
  revalidatePath(`/records/${recordId}`);
  if (skipped) return { ok: false, message: 'Hazard checks are turned off (HAZARD_CHECKS=on in the settings).' };
  if (failed) return { ok: false, message: `${failed} photo check${failed === 1 ? '' : 's'} failed. Try again later.` };
  return { ok: true, message: found ? `${found} possible hazard${found === 1 ? '' : 's'} found.` : 'Nothing found. This does not mean it is safe.' };
}
