import Link from 'next/link';
import { canSetUp } from '@/lib/nav';
import { NavLinks } from './NavLinks';
import { ProjectSwitcher } from './ProjectSwitcher';
import { UserMenu } from './UserMenu';
import { AlertBell } from './AlertBell';

/**
 * Top bar. Left: logo, then the project (a menu to switch). Middle: the four sections.
 * Right: Ask Safi, the alerts bell, then the person's menu (account, project setup, sign out).
 */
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
        <span className="bar-divider" aria-hidden />
        <ProjectSwitcher current={projectId} projects={list} canCreate={canCreate && !!projects} />
        <NavLinks projectId={projectId} role={role} />
        <AlertBell />
        <UserMenu name={userName ?? 'You'} role={role} setupHref={canSetUp(role) ? `/p/${projectId}/setup` : undefined} />
      </header>
      <main className="page">{children}</main>
    </>
  );
}
