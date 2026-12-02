import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { devMode } from '@/lib/dev';
import { devSignIn } from '@/app/actions';
import { SignInForm } from '@/components/SignInForm';
import { getDb } from '@/lib/server';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  if (await getSession()) redirect('/');
  const devUsers = devMode()
    ? await getDb().query<{ id: string; name: string; role: string }>(
        `select p.id, p.name, string_agg(distinct m.role::text, ', ') as role
           from profiles p join project_members m on m.user_id = p.id group by 1, 2 order by 2`)
    : [];
  return (
    <div className="login-wrap">
      <section className="login-brand">
        {/* Logo artwork from the brand pack; the faint S is the brand's large-mark motif. */}
        <a href="https://safesight.ca" className="logo-link" aria-label="SafeSight website"><img className="logo" src="/brand/logo-horizontal-white.svg" alt="SafeSight" /></a>
        <img className="mark" src="/brand/icon-white.svg" alt="" aria-hidden="true" />
        <div>
          <p className="tagline">Safety Through Intelligence</p>
          <p className="descriptor">Wearable AI for construction safety</p>
          <p className="support">Less paperwork. Clearer review. Better follow-through.</p>
        </div>
        <a className="foot" href="https://safesight.ca">← Back to safesight.ca</a>
      </section>
      <section className="login-panel">
        <div className="login">
          <h1>Sign in</h1>
          <p className="sub">Review site issues and track them to closure.</p>
          <div className="accent-bar" style={{ marginBottom: 22 }} />
          <SignInForm />
          <p className="need-account">
            Need an account? Accounts are set up for each project team.{' '}
            <a href="https://safesight.ca/contact/#inquiry">Contact us</a>
          </p>
          {devUsers.length > 0 && (
            <form action={devSignIn} className="stack dev">
              <label className="field">Development only: sign in as
                <select name="userId">{devUsers.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}</select>
              </label>
              <button type="submit" className="secondary">Use this demo user</button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
