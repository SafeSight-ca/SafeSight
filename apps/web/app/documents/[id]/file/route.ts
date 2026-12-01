import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { documentDownloadUrl } from '@/lib/services/documents';

/** Dashboard link to a document's original file: checks membership, then a short-lived storage link. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSession();
  if (!ctx) return NextResponse.redirect(new URL('/login', req.url));
  try {
    const { url } = await documentDownloadUrl(ctx, { documentId: (await params).id });
    return NextResponse.redirect(new URL(url, req.url));
  } catch (e) {
    if (e instanceof AppError) return new NextResponse('Not found', { status: 404 });
    throw e;
  }
}
