import type { AlertRow } from '@/lib/services/alerts';
import { Empty } from './Bits';

/** "just now", "5 min ago", "3 h ago", "Dec 1". */
export function ago(when: string | Date): string {
  const t = new Date(when);
  const s = (Date.now() - t.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return t.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
}

/** All alerts, as rows. */
export function AlertList({ alerts }: { alerts: AlertRow[] }) {
  if (!alerts.length) return <Empty title="No alerts yet">New jobs, repairs to check and urgent hazards will show here.</Empty>;
  const manyProjects = new Set(alerts.map((a) => a.project_id)).size > 1;
  return (
    <div className="alert-list">
      {alerts.map((a) => (
        <a key={a.id} href={`/alerts/${a.id}`} className={`row-card alert-row${a.read_at ? '' : ' attention unread'}${a.urgent ? ' urgent' : ''}`}>
          <div>
            <div className="row-title">{a.title}</div>
            {a.body && <div className="sub">{a.body}</div>}
          </div>
          <div className="when">{ago(a.created_at)}{manyProjects ? <><br />{a.project_name}</> : null}</div>
        </a>
      ))}
    </div>
  );
}
