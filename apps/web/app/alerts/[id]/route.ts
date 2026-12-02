import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { openAlert } from '@/lib/services/alerts';
import { AppError } from '@/lib/errors';

/** Opening an alert (from the bell or an email list): mark it read, go to its record. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getSession();
  if (!ctx) redirect('/login');
  const { id } = await params;
  let to = '/alerts';
  try {
    const a = await openAlert(ctx, { alertId: id });
    to = a.record_id ? `/records/${a.record_id}` : `/p/${a.project_id}`;
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
  }
  redirect(to);
}
