'use client';

import { useRouter } from 'next/navigation';

/** The project name in the top bar; with more than one project (or a new one to make), a menu. */
export function ProjectSwitcher({ current, projects, canCreate }: { current: string; projects: Array<{ id: string; name: string }>; canCreate: boolean }) {
  const router = useRouter();
  const name = projects.find((p) => p.id === current)?.name ?? '';
  if (projects.length < 2 && !canCreate) return <span className="project">{name}</span>;
  return (
    <select className="project-switch" value={current} aria-label="Project" onChange={(e) => {
      const v = e.target.value;
      router.push(v === '__new' ? '/projects/new' : `/p/${v}/review`);
    }}>
      {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      {canCreate && <option value="__new">New project…</option>}
    </select>
  );
}
