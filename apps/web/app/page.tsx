import { redirect } from 'next/navigation';
import { getSession } from '@/lib/session';
import { getMe } from '@/lib/services/me';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const ctx = await getSession();
  if (!ctx) redirect('/login');
  const me = await getMe(ctx);
  if (!me.projects.length) {
    return (
      <main className="page">
        <h1>No projects yet</h1>
        <p className="sub">You are signed in as {me.user.name ?? 'a new user'}, but no project has added you. Ask a project admin to add you.</p>
      </main>
    );
  }
  redirect(`/p/${me.projects[0].id}/review`);
}
