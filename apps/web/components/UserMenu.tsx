'use client';

import Link from 'next/link';
import { signOut } from '@/app/actions';
import { Dropdown } from './Dropdown';

const ROLE: Record<string, string> = { worker: 'Worker', reviewer: 'Supervisor', assignee: 'Contractor', admin: 'Admin' };
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** A round button with the person's initials: who they are, their account, project setup, sign out. */
export function UserMenu({ name, role, setupHref }: { name: string; role?: string; setupHref?: string }) {
  return (
    <Dropdown label="Your menu" align="right" className="user-menu" button={<span className="avatar">{initials(name)}</span>}>
      <div className="menu-who"><strong>{name}</strong>{role && <span>{ROLE[role] ?? role} on this project</span>}</div>
      <hr />
      <Link href="/account">Your account and password</Link>
      {setupHref && <Link href={setupHref}>Project setup</Link>}
      <hr />
      <form action={signOut}><button type="submit" className="menu-item">Sign out</button></form>
    </Dropdown>
  );
}
