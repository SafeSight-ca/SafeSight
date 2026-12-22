import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb } from '@/lib/server';
import { saveWorkerResult, workerTokenOk } from '@/lib/services/hazards';
import { AppError } from '@/lib/errors';

const Body = z.object({
  evidenceId: z.guid(),
  level: z.enum(['fast', 'standard', 'deep']),
  model: z.string().min(1).max(100),
  version: z.string().min(1).max(100),
  findings: z.array(z.unknown()).max(20).optional(),
  error: z.string().max(2000).optional(),
  durationMs: z.number().int().min(0).optional(),
});

/** The hazard worker (the Spark) sends what its model found on one photo (see /api/hazards/queue). */
export async function POST(req: Request) {
  if (!workerTokenOk(req.headers.get('authorization'))) return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'worker token missing or wrong' } }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: { code: 'INVALID', message: 'body does not match', details: parsed.error.issues.slice(0, 5) } }, { status: 400 });
  try {
    return NextResponse.json(await saveWorkerResult(getDb(), parsed.data));
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: { code: e.code, message: e.message } }, { status: e.code === 'NOT_FOUND' ? 404 : 400 });
    if (e instanceof Error && /answer format/.test(e.message)) return NextResponse.json({ error: { code: 'INVALID', message: e.message } }, { status: 400 });
    throw e;
  }
}
