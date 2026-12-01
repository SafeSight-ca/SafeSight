import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { exportPlaces } from '@/lib/services/project-setup';

/** Every place and asset as a CSV file, in the same columns the import reads. */
export async function GET(req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const ctx = await getSession();
  if (!ctx) return NextResponse.redirect(new URL('/login', req.url));
  try {
    const csv = await exportPlaces(ctx, { projectId: (await params).projectId });
    return new NextResponse(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="safesight-places.csv"', 'cache-control': 'private, no-store' } });
  } catch (e) {
    if (e instanceof AppError && (e.code === 'NOT_FOUND' || e.code === 'NOT_ALLOWED')) return new NextResponse('Not found', { status: 404 });
    throw e;
  }
}
