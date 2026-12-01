import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { getProjectSettings } from '@/lib/services/project-setup';
import { ProjectForm } from '@/components/ProjectForm';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Project setup' };

export default async function ProjectSetup({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const s = await getProjectSettings(ctx, { projectId });
  const steps = [
    { done: s.counts.locations > 0, text: 'Add the buildings, levels, rooms and areas', href: 'places' },
    { done: s.counts.assets > 0, text: 'Add the doors, windows, panels and other items, or import a spreadsheet', href: 'places' },
    { done: s.counts.locations > 0, text: 'Print the QR labels and put them up', href: 'places#qr' },
    { done: s.counts.people > 1, text: 'Add the people and their roles', href: 'people' },
    { done: true, text: 'Check the checklists and record types', href: 'rules' },
  ];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Project setup</h1>
          <p className="sub">{s.counts.locations} places · {s.counts.assets} items · {s.counts.people} people · {s.counts.records} records</p>
        </div>
        {s.canEdit && <Link className="btn" href="/projects/new">New project</Link>}
      </div>
      <div className="grid2">
        <ProjectForm projectId={projectId} canEdit={s.canEdit} initial={{ name: s.name, timeZone: s.timeZone, cameraEnabled: s.cameraEnabled }} />
        <section className="card section">
          <h2>Getting a project ready</h2>
          <ol className="todo">
            {steps.map((x) => <li key={x.text} className={x.done ? 'done' : undefined}><Link href={`/p/${projectId}/setup/${x.href}`}>{x.text}</Link></li>)}
          </ol>
        </section>
      </div>
      {!s.canEdit && <p className="hint">Only a supervisor or admin can change the project.</p>}
    </>
  );
}
