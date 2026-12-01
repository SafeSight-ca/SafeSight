import { Shell } from '@/components/Shell';
import { projectPage } from '@/lib/page-context';

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { me, project } = await projectPage(projectId);
  return <Shell projectId={projectId} projectName={project.name} userName={me.user.name} role={project.role} projects={me.projects as Array<{ id: string; name: string; role: string }>}>{children}</Shell>;
}
