import Link from 'next/link';
import { historyLabel } from '@/lib/labels';
import { Time } from '@/components/Time';
import { Empty } from '@/components/Bits';
import type { shiftSummary } from '@/lib/services/dashboard';

/** What happened on each record in the last hours (the shift summary). */
export function ShiftActivity({ s }: { s: Awaited<ReturnType<typeof shiftSummary>> }) {
  if (s.records.length === 0) return <Empty title="No activity in this time" />;
  return (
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
                <div>{historyLabel(e.event)} · {e.by_name ?? 'System'}{e.actor_type === 'ai' && <span className="pill ai" style={{ marginLeft: 6 }} title="Done by Safi, the AI assistant, for this person">via Safi</span>} <span className="when"><Time value={e.at} mode="time" /></span></div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
