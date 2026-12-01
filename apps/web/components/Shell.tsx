import Link from 'next/link';
import { signOut } from '@/app/actions';
import { NavLinks } from './NavLinks';

/** Top bar with the four dashboard views. */
export function Shell({ projectId, projectName, userName, role, children }: {
  projectId: string; projectName?: string; userName?: string | null; role?: string; children: React.ReactNode;
}) {
  return (
    <>
      <header className="topbar">
        <Link href={`/p/${projectId}/review`} className="brand"><span className="brand-dot" />SafeSight</Link>
        <NavLinks projectId={projectId} />
        <div className="who">
          <span>{projectName}</span>
          <span>{userName}{role ? ` · ${role}` : ''}</span>
          <form action={signOut}><button type="submit">Sign out</button></form>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
