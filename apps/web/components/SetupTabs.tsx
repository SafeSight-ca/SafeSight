'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [['', 'Project'], ['/people', 'People'], ['/places', 'Places and items'], ['/rules', 'Checklists and record types'], ['/models', 'AI models']] as const;

/** The parts of project setup. Editors of a checklist or record type count as the checklists tab. */
export function SetupTabs({ projectId, showModels }: { projectId: string; showModels: boolean }) {
  const path = usePathname();
  const root = `/p/${projectId}/setup`;
  const active = (key: string) => key === '' ? path === root
    : key === '/rules' ? /\/setup\/(rules|checklists|workflows)/.test(path) : path.startsWith(root + key);
  return (
    <nav className="subtabs" aria-label="Setup">
      {TABS.filter(([key]) => key !== '/models' || showModels).map(([key, label]) => <Link key={key} href={root + key} className={active(key) ? 'active' : undefined}>{label}</Link>)}
    </nav>
  );
}
