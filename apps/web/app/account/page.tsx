import { requireSession } from '@/lib/session';
import { getMe } from '@/lib/services/me';
import { Shell } from '@/components/Shell';
import { PasswordForm } from '@/components/PasswordForm';
import { AlertEmailForm } from '@/components/AlertEmailForm';
import { getAlertEmailSetting } from '@/lib/services/alerts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Your account' };

const ROLE: Record<string, string> = { worker: 'Worker', reviewer: 'Supervisor', assignee: 'Contractor', admin: 'Admin' };

export default async function Account() {
  const ctx = await requireSession();
  const [me, alertSetting] = await Promise.all([getMe(ctx), getAlertEmailSetting(ctx)]);
  const first = me.projects[0] as { id: string; name: string; role: string } | undefined;
  const body = (
    <>
      <div className="page-head"><div><h1>{me.user.name ?? 'Your account'}</h1><p className="sub">Your projects, alerts and password.</p></div></div>
      <div className="grid2">
        <section className="card section">
          <h2>Projects</h2>
          <table><tbody>
            {(me.projects as Array<{ id: string; name: string; role: string }>).map((p) => <tr key={p.id}><td><a href={`/p/${p.id}/review`}>{p.name}</a></td><td>{ROLE[p.role] ?? p.role}</td></tr>)}
          </tbody></table>
        </section>
        <PasswordForm />
        <AlertEmailForm email={alertSetting.email} on={alertSetting.emailAlerts} />
      </div>
    </>
  );
  return first ? <Shell projectId={first.id} projectName={first.name} userName={me.user.name} role={first.role} projects={me.projects as Array<{ id: string; name: string; role: string }>}>{body}</Shell> : <main className="page">{body}</main>;
}
