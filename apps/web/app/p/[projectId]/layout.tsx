import { Shell } from '@/components/Shell';
import { Suspense } from 'react';
import { projectPage } from '@/lib/page-context';
import { SectionTabs } from '@/components/SectionTabs';

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { me, project } = await projectPage(projectId);
  return <Shell projectId={projectId} projectName={project.name} userName={me.user.name} role={project.role} projects={me.projects as Array<{ id: string; name: string; role: string }>}>
    <Suspense><SectionTabs projectId={projectId} role={project.role} /></Suspense>
    {children}
  </Shell>;
}
