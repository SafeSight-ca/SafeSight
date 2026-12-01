import Link from 'next/link';
import { signOut } from '@/app/actions';
import { NavLinks } from './NavLinks';
import { ProjectSwitcher } from './ProjectSwitcher';

/** Top bar: four sections, the assistant, Setup, the project menu and the person. */
const ROLE_NAME: Record<string, string> = { worker: 'worker', reviewer: 'supervisor', assignee: 'contractor', admin: 'admin' };

export function Shell({ projectId, projectName, userName, role, projects, children }: {
  projectId: string; projectName?: string; userName?: string | null; role?: string;
  /** All the person's projects, for the switcher. */
  projects?: Array<{ id: string; name: string; role: string }>;
  children: React.ReactNode;
}) {
  const list = projects ?? [{ id: projectId, name: projectName ?? '', role: role ?? '' }];
  const canCreate = list.some((p) => p.role === 'reviewer' || p.role === 'admin');
  return (
    <>
      <header className="topbar">
        <Link href={`/p/${projectId}`} className="brand" aria-label="SafeSight home">
          {/* The wordmark is artwork: never retype it (brand guide). */}
          <img src="/brand/logo-horizontal-white.svg" alt="SafeSight" />
        </Link>
        <NavLinks projectId={projectId} role={role} />
        <div className="who">
          <ProjectSwitcher current={projectId} projects={list} canCreate={canCreate && !!projects} />
          <Link href="/account" className="me" title="Your account"><span className="name">{userName}</span>{role ? <span className="role"> · {ROLE_NAME[role] ?? role}</span> : null}</Link>
          <form action={signOut}><button type="submit">Sign out</button></form>
        </div>
      </header>
      <main className="page">{children}</main>
    </>
  );
}
