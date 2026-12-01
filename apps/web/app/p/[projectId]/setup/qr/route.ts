import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { qrLabels } from '@/lib/services/project-setup';
import { qrSheet } from '@/lib/reports/qr-sheet';

/** PDF of QR labels. ?rooms=1&buildings=1&assets=1&under=<place id> */
export async function GET(req: Request, { params }: { params: Promise<{ projectId: string }> }) {
  const ctx = await getSession();
  if (!ctx) return NextResponse.redirect(new URL('/login', req.url));
  const { projectId } = await params;
  const q = new URL(req.url).searchParams;
  try {
    const { projectName, labels } = await qrLabels(ctx, {
      projectId, rooms: q.get('rooms') === '1', buildings: q.get('buildings') === '1', assets: q.get('assets') === '1', under: q.get('under') || undefined,
    });
    const bytes = await qrSheet(labels, `${projectName} QR labels`);
    const name = `safesight-qr-labels-${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}.pdf`;
    return new NextResponse(bytes as unknown as BodyInit, { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'private, no-store' } });
  } catch (e) {
    if (e instanceof AppError && (e.code === 'NOT_FOUND' || e.code === 'NOT_ALLOWED')) return new NextResponse('Not found', { status: 404 });
    throw e;
  }
}
