'use client';

import Link from 'next/link';
import { Dropdown } from './Dropdown';

/** The project name next to the logo; a menu to switch project or start a new one. */
export function ProjectSwitcher({ current, projects, canCreate }: { current: string; projects: Array<{ id: string; name: string }>; canCreate: boolean }) {
  const name = projects.find((p) => p.id === current)?.name ?? '';
  if (projects.length < 2 && !canCreate) return <span className="project-name">{name}</span>;
  return (
    <Dropdown label="Change project" className="project-menu" button={<><span className="project-name">{name}</span><span className="caret">▾</span></>}>
      <div className="menu-title">Projects</div>
      {projects.map((p) => <Link key={p.id} href={`/p/${p.id}`} className={p.id === current ? 'on' : undefined}>{p.name}</Link>)}
      {canCreate && <><hr /><Link href="/projects/new">+ New project</Link></>}
    </Dropdown>
  );
}
