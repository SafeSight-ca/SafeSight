import { projectPage } from '@/lib/page-context';
import { listPeople } from '@/lib/services/project-setup';
import { PeopleEditor } from '@/components/PeopleEditor';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'People' };

export default async function People({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const data = await listPeople(ctx, { projectId });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>People</h1>
          <p className="sub">Who can use this project and what they may do. Someone new gets an account and a temporary password.</p>
        </div>
      </div>
      <PeopleEditor projectId={projectId} people={data.people} me={data.me} canManage={data.canManage} isAdmin={data.isAdmin} />
    </>
  );
}
