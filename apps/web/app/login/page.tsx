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
      <div className="card login">
        <h1><span className="brand-dot" />SafeSight</h1>
        <p className="sub" style={{ marginBottom: 16 }}>Sign in to review site issues.</p>
        <SignInForm />
        {devUsers.length > 0 && (
          <form action={devSignIn} className="stack" style={{ marginTop: 20, borderTop: '1px solid var(--line)', paddingTop: 16 }}>
            <label className="field">Development only: sign in as
              <select name="userId">{devUsers.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}</select>
            </label>
            <button type="submit" className="secondary">Use this demo user</button>
          </form>
        )}
      </div>
    </div>
  );
}
