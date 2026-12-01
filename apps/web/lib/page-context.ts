import 'server-only';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { requireSession } from './session';
import { getMe } from './services/me';

/** The session plus who the person is and their role in this project (404 if not a member). */
export const projectPage = cache(async (projectId: string) => {
  const ctx = await requireSession();
  const me = await getMe(ctx);
  const project = me.projects.find((p) => p.id === projectId);
  if (!project) notFound();
  return { ctx, me, project: project as { id: string; name: string; role: string } };
});
