import { NextResponse } from 'next/server';
import { getDb, getStorage } from '@/lib/server';
import { hazardQueue, workerTokenOk } from '@/lib/services/hazards';
import { AppError } from '@/lib/errors';
import type { HazardLevel } from '@/lib/hazards/findings';

/**
 * The overnight worker (for example on the DGX Spark) asks which photos still need a
 * check by its model. GET ?level=deep&model=<name>&version=<v>&since_hours=26&limit=20
 * with "Authorization: Bearer <HAZARD_WORKER_TOKEN>".
 */
export async function GET(req: Request) {
  if (!workerTokenOk(req.headers.get('authorization'))) return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'worker token missing or wrong' } }, { status: 401 });
  const u = new URL(req.url);
  const model = u.searchParams.get('model') ?? '', version = u.searchParams.get('version') ?? '';
  if (!model || !version) return NextResponse.json({ error: { code: 'INVALID', message: 'model and version are required' } }, { status: 400 });
  try {
    return NextResponse.json(await hazardQueue(getDb(), getStorage(), {
      level: (u.searchParams.get('level') ?? 'deep') as HazardLevel, model, version,
      sinceHours: Number(u.searchParams.get('since_hours')) || undefined, limit: Number(u.searchParams.get('limit')) || undefined,
    }));
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: { code: e.code, message: e.message } }, { status: 400 });
    throw e;
  }
}
