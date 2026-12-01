import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { shiftSummary } from '@/lib/services/dashboard';
import { historyLabel } from '@/lib/labels';
import { Time } from '@/components/Time';
import { Empty } from '@/components/Bits';

export const dynamic = 'force-dynamic';

export default async function Shift({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ hours?: string }> }) {
  const { projectId } = await params;
  const hours = Number((await searchParams).hours) || 12;
  const { ctx } = await projectPage(projectId);
  const s = await shiftSummary(ctx, { projectId, sinceHours: hours });
  return (
    <>
      <div className="page-head">
        <div><h1>Shift summary</h1><p className="sub">{s.totalEvents} events on {s.records.length} records in the last {s.sinceHours} hours.</p></div>
        <div className="tabs">{[12, 24, 72, 168].map((h) => <Link key={h} href={`?hours=${h}`} className={h === s.sinceHours ? 'on' : undefined}>{h < 48 ? `${h} h` : `${h / 24} days`}</Link>)}</div>
      </div>
      {s.records.length === 0 ? <Empty title="No activity in this time" /> : (
        <div className="list">
          {s.records.map((r) => (
            <div key={r.record_id} className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
                <Link href={`/records/${r.record_id}`} className="row-title">
                  {r.asset_tag && <span className="pill tag" style={{ marginRight: 8 }}>{r.asset_tag}</span>}{r.description || 'No description'}
                </Link>
                <span className="pill active">{r.status_label}</span>
              </div>
              <div className="hint" style={{ marginBottom: 6 }}>{r.location_path}</div>
              <ul className="timeline">
                {r.events.map((e) => (
                  <li key={e.id}>
                    <span className={`dot ${e.actor_type === 'ai' ? 'is-ai' : e.event.startsWith('decision:') ? 'is-decision' : e.event === 'status_changed' ? 'is-status' : ''}`} />
                    <div>{historyLabel(e.event)} · {e.by_name ?? 'System'}{e.actor_type === 'ai' && <span className="pill ai" style={{ marginLeft: 6 }}>AI</span>} <span className="when"><Time value={e.at} mode="time" /></span></div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
