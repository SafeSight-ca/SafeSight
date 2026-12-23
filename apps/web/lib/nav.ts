/**
 * The dashboard's sections: four tabs, each with its own sub-tabs, plus the assistant
 * button and Setup on the right. Old addresses (/review, /actions, /places, /shift ...)
 * stay; they just belong to a section now.
 */
export interface SubTab { label: string; href: string; active: (path: string, view: string | null) => boolean }
export interface Section { key: string; label: string; href: string; owns: (path: string) => boolean; sub?: SubTab[] }

const reviewer = (role?: string) => role === 'reviewer' || role === 'admin';
/** The page name right after /p/<project>/ ("review", "places" ...), or null. */
const pageOf = (path: string) => /^\/p\/[^/]+\/([^/]+)$/.exec(path)?.[1] ?? null;
const is = (path: string, ...names: string[]) => names.includes(pageOf(path) ?? '');

export function sectionsFor(role?: string): Section[] {
  const isReview = (p: string, v: string | null) => is(p, 'review') && v !== 'all' && v !== 'closed';
  const isAll = (p: string, v: string | null) => is(p, 'review') && (v === 'all' || v === 'closed');
  const work: Section = {
    key: 'work', label: 'Work', href: role === 'assignee' ? '/actions' : '/review',
    owns: (p) => is(p, 'review', 'actions', 'ai') || p.startsWith('/records/'),
    sub: [
      ...(role === 'assignee' ? [] : [{ label: reviewer(role) ? 'To review' : 'My open records', href: '/review', active: isReview }]),
      { label: role === 'assignee' ? 'My work' : 'Open work', href: '/actions', active: (p: string) => is(p, 'actions') },
      { label: role === 'assignee' ? 'My records' : 'All records', href: '/review?view=all', active: isAll },
      ...(reviewer(role) ? [{ label: 'AI suggestions', href: '/ai', active: (p: string) => is(p, 'ai') }] : []),
      ...(reviewer(role) ? [{ label: 'Offline', href: '/offline', active: (p: string) => is(p, 'offline') }] : []),
    ],
  };
  if (role === 'assignee') return [work];
  return [
    { key: 'today', label: 'Today', href: '/today', owns: (p) => is(p, 'today', 'shift') },
    work,
    { key: 'checklists', label: 'Checklists', href: '/checklists', owns: (p) => is(p, 'checklists') || p.startsWith('/checklists/') },
    {
      key: 'site', label: 'Site', href: '/places', owns: (p) => is(p, 'places', 'documents'),
      sub: [
        { label: 'Places', href: '/places', active: (p) => is(p, 'places') },
        { label: 'Documents', href: '/documents', active: (p) => is(p, 'documents') },
      ],
    },
  ];
}

export const canSetUp = reviewer;
/** Where a person lands when they open a project. */
export const homeFor = (role?: string) => (role === 'assignee' ? '/actions' : '/today');
