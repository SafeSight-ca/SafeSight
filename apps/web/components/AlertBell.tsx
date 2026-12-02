import { getSession } from '@/lib/session';
import { listAlerts } from '@/lib/services/alerts';
import { markAllAlertsRead } from '@/app/alerts/actions';
import { Dropdown } from './Dropdown';
import { ago } from './AlertList';

/** The bell in the top bar: how many alerts are new, and the latest few. */
export async function AlertBell() {
  const ctx = await getSession();
  if (!ctx) return null;
  // If the alerts table is missing (database not updated yet), the rest of the page still works.
  const data = await listAlerts(ctx, { limit: 8 }).catch((e) => { console.error('alerts', e); return null; });
  if (!data) return null;
  const { alerts, unread } = data;
  const manyProjects = new Set(alerts.map((a) => a.project_id)).size > 1;
  const urgent = alerts.some((a) => a.urgent && !a.read_at);
  return (
    <Dropdown label={unread ? `Alerts, ${unread} new` : 'Alerts'} align="right" className="alert-bell" button={
      <span className="bell">
        <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread > 0 && <span className={`bell-count${urgent ? ' urgent' : ''}`}>{unread > 99 ? '99+' : unread}</span>}
      </span>
    }>
      <div className="menu-head">
        <strong>Alerts</strong>
        {unread > 0 && <form action={markAllAlertsRead}><button type="submit" className="link-btn">Mark all read</button></form>}
      </div>
      {alerts.length === 0
        ? <p className="menu-empty">Nothing yet. New jobs, repairs to check and urgent hazards show here.</p>
        : alerts.map((a) => (
          // A plain link: opening marks the alert read, so it must not be prefetched.
          <a key={a.id} href={`/alerts/${a.id}`} className={`alert-item${a.read_at ? '' : ' unread'}${a.urgent ? ' urgent' : ''}`}>
            <span className="t">{a.title}</span>
            {a.body && <span className="b">{a.body}</span>}
            <span className="w">{ago(a.created_at)}{manyProjects ? ` · ${a.project_name}` : ''}</span>
          </a>
        ))}
      <hr />
      <a href="/alerts">See all alerts</a>
    </Dropdown>
  );
}
