import { SetupTabs } from '@/components/SetupTabs';

export default async function SetupLayout({ children, params }: { children: React.ReactNode; params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return (
    <>
      <SetupTabs projectId={projectId} />
      {children}
    </>
  );
}
