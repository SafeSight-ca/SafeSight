import { redirect } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { homeFor } from '@/lib/nav';

/** Opening a project: Today for most people, their own work for a contractor. */
export default async function ProjectHome({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { project } = await projectPage(projectId);
  redirect(`/p/${projectId}${homeFor(project.role)}`);
}
