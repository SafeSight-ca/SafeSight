'use server';

import { revalidatePath } from 'next/cache';
import { AppError } from '@/lib/errors';
import { getSession } from '@/lib/session';
import { documentUploadUrl, ingestDocument } from '@/lib/services/documents';

type Result<T> = ({ ok: true } & T) | { ok: false; message: string };
const fail = (e: unknown): { ok: false; message: string } => {
  if (e instanceof AppError) return { ok: false, message: e.message[0].toUpperCase() + e.message.slice(1) + '.' };
  console.error('document action failed', e);
  return { ok: false, message: 'Something went wrong. Try again.' };
};

export async function startDocumentUpload(projectId: string, contentType: string): Promise<Result<{ fileRef: string; uploadUrl: string }>> {
  try {
    const ctx = await getSession();
    if (!ctx) return { ok: false, message: 'Your session ended. Sign in again.' };
    return { ok: true, ...(await documentUploadUrl(ctx, { projectId, contentType })) };
  } catch (e) { return fail(e); }
}

export async function finishDocumentUpload(input: { projectId: string; fileRef: string; contentType: string; title: string; revision: string; docType: string }):
  Promise<Result<{ pages: number; passages: number; replaced: string | null }>> {
  try {
    const ctx = await getSession();
    if (!ctx) return { ok: false, message: 'Your session ended. Sign in again.' };
    const out = await ingestDocument(ctx, input);
    revalidatePath(`/p/${input.projectId}/documents`);
    return { ok: true, pages: out.pages, passages: out.passages, replaced: out.replaced };
  } catch (e) { return fail(e); }
}
