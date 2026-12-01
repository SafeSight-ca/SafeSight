'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { sectionsFor } from '@/lib/nav';

/** The four sections and the Ask Safi button. On a phone the sections fold into a menu. */
export function NavLinks({ projectId, role }: { projectId: string; role?: string }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  const base = `/p/${projectId}`;
  const sections = sectionsFor(role);
  return (
    <>
      <button type="button" className="menu-btn" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '✕' : '☰'}</button>
      <nav className={`nav${open ? ' open' : ''}`}>
        {sections.map((s) => <Link key={s.key} href={base + s.href} className={s.owns(path) ? 'active' : undefined}>{s.label}</Link>)}
        <span className="nav-right">
          <Link href={`${base}/assistant`} className={`ask${path.endsWith('/assistant') ? ' active' : ''}`}><img src="/safi/avatar-64.png" alt="" width={22} height={22} />Ask Safi</Link>
        </span>
      </nav>
    </>
  );
}
