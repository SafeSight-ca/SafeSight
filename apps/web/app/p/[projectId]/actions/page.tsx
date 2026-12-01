import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { listActions } from '@/lib/services/dashboard';
import { Time } from '@/components/Time';
import { Empty, StatusPill } from '@/components/Bits';

export const dynamic = 'force-dynamic';

export default async function ActionTracker({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ status?: string }> }) {
  const { projectId } = await params;
  const status = ((await searchParams).status ?? 'open') as 'open' | 'completed' | 'all';
  const { ctx } = await projectPage(projectId);
  const { actions } = await listActions(ctx, { projectId, status });
  const overdue = actions.filter((a) => a.overdue).length;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Action tracker</h1>
          <p className="sub">Assigned repair work. {status === 'open' && (overdue ? <strong style={{ color: 'var(--bad)' }}>{overdue} overdue.</strong> : 'Nothing overdue.')}</p>
        </div>
        <div className="tabs">
          {(['open', 'completed', 'all'] as const).map((s) => <Link key={s} href={`?status=${s}`} className={s === status ? 'on' : undefined}>{s[0].toUpperCase() + s.slice(1)}</Link>)}
        </div>
      </div>
      {actions.length === 0 ? <Empty title="No assigned work">Approved items with an owner and a due date appear here.</Empty> : (
        <table>
          <thead><tr><th>Asset</th><th>Work</th><th>Owner</th><th>Due</th><th>Record status</th></tr></thead>
          <tbody>
            {actions.map((a) => (
              <tr key={a.id} className={a.overdue ? 'overdue' : undefined}>
                <td>{a.asset_tag ? <span className="pill tag">{a.asset_tag}</span> : '—'}<div className="hint">{a.location_path}</div></td>
                <td><Link href={`/records/${a.record_id}`}>{a.instruction || a.description || 'Open the record'}</Link>
                  {a.instruction && a.description && <div className="hint">{a.description}</div>}</td>
                <td>{a.owner_name ?? '—'}</td>
                <td><Time value={a.due_date} mode="day" />{a.overdue && <div><span className="pill bad">Overdue</span></div>}
                  {a.completed_at && <div className="hint">Done <Time value={a.completed_at} mode="date" /></div>}</td>
                <td><StatusPill label={a.status_label} phase={a.status === 'completed' ? 'done' : 'active'} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
