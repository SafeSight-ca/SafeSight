import { NextResponse } from 'next/server';
import { getSession } from './session';
import { AppError } from './errors';
import { zoneOr } from './reports/pdf';
import type { Ctx } from './context';
import type { ReportFile } from './services/reports';

/** GET handler for a PDF report: signed-in only, same access as the page, times in the reader's zone (?tz=). */
export function reportRoute(make: (ctx: Ctx, id: string, timeZone: string) => Promise<ReportFile>) {
  return async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const ctx = await getSession();
    if (!ctx) return NextResponse.redirect(new URL('/login', req.url));
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse('Not found', { status: 404 });
    const timeZone = zoneOr(new URL(req.url).searchParams.get('tz'), process.env.SAFESIGHT_TIME_ZONE || 'UTC');
    try {
      const file = await make(ctx, id, timeZone);
      return new NextResponse(file.bytes as unknown as BodyInit, {
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': `attachment; filename="${file.filename}"`,
          'cache-control': 'private, no-store',
        },
      });
    } catch (e) {
      if (e instanceof AppError && (e.code === 'NOT_FOUND' || e.code === 'NOT_ALLOWED')) return new NextResponse('Not found', { status: 404 });
      throw e;
    }
  };
}
