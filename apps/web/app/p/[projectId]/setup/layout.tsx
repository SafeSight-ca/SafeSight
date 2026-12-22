import { projectPage } from '@/lib/page-context';
import { SetupTabs } from '@/components/SetupTabs';

export default async function SetupLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { project } = await projectPage(projectId);
  return (
    <>
      <SetupTabs projectId={projectId} showModels={project.role === 'reviewer' || project.role === 'admin'} />
      {children}
    </>
  );
}
