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
        <Link href={`/p/${projectId}/review`} className="brand" aria-label="SafeSight home">
          {/* The wordmark is artwork: never retype it (brand guide). */}
          <img src="/brand/logo-horizontal-white.svg" alt="SafeSight" />
        </Link>
        <NavLinks projectId={projectId} />
        <div className="who">
          <span className="project">{projectName}</span>
          <span><span className="name">{userName}</span>{role ? <span className="role"> · {role}</span> : null}</span>
          <form action={signOut}><button type="submit">Sign out</button></form>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
