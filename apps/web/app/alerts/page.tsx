import { requireSession } from '@/lib/session';
import { getMe } from '@/lib/services/me';
import { listAlerts } from '@/lib/services/alerts';
import { Shell } from '@/components/Shell';
import { AlertList } from '@/components/AlertList';
import { markAllAlertsRead } from './actions';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Alerts' };

export default async function Alerts() {
  const ctx = await requireSession();
  const [me, { alerts, unread }] = await Promise.all([getMe(ctx), listAlerts(ctx, { limit: 100 })]);
  const projects = me.projects as Array<{ id: string; name: string; role: string }>;
  const first = projects[0];
  const body = (
    <>
      <div className="page-head">
        <div><h1>Alerts</h1><p className="sub">{unread ? `${unread} new.` : 'All read.'} Email copies can be turned off under <a href="/account">Your account</a>.</p></div>
        {unread > 0 && <form action={markAllAlertsRead}><button type="submit" className="secondary">Mark all read</button></form>}
      </div>
      <AlertList alerts={alerts} />
    </>
  );
  return first ? <Shell projectId={first.id} projectName={first.name} userName={me.user.name} role={first.role} projects={projects}>{body}</Shell> : <main className="page">{body}</main>;
}
