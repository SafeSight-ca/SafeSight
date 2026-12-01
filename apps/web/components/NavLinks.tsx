'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [['review', 'Review queue'], ['actions', 'Action tracker'], ['places', 'Locations'], ['shift', 'Shift summary'], ['checklists', 'Checklists'], ['documents', 'Documents'], ['assistant', 'Assistant'], ['setup', 'Setup']] as const;

export function NavLinks({ projectId }: { projectId: string }) {
  const path = usePathname();
  return (
    <nav className="nav">
      {TABS.map(([key, label]) => (
        <Link key={key} href={`/p/${projectId}/${key}`} className={path.startsWith(`/p/${projectId}/${key}`) ? 'active' : undefined}>{label}</Link>
      ))}
    </nav>
  );
}
