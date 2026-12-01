'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { sectionsFor } from '@/lib/nav';

/** The sub-tabs of the section the page belongs to (Work: To review · Open work · All records ...). */
export function SectionTabs({ projectId, role }: { projectId: string; role?: string }) {
  const path = usePathname();
  const view = useSearchParams().get('view');
  const section = sectionsFor(role).find((s) => s.owns(path));
  if (!section?.sub || section.sub.length < 2) return null;
  return (
    <nav className="subtabs" aria-label={section.label}>
      {section.sub.map((t) => <Link key={t.label} href={`/p/${projectId}${t.href}`} className={t.active(path, view) ? 'active' : undefined}>{t.label}</Link>)}
    </nav>
  );
}
