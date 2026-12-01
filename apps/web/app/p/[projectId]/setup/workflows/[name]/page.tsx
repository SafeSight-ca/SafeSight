import Link from 'next/link';
import { notFound } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { getWorkflowDefinition, listDefinitions } from '@/lib/services/definitions';
import { WorkflowEditor } from '@/components/WorkflowEditor';
import { Time } from '@/components/Time';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Record type' };

export default async function WorkflowSetup({ params, searchParams }: { params: Promise<{ projectId: string; name: string }>; searchParams: Promise<{ v?: string }> }) {
  const { projectId, name } = await params;
  const { v } = await searchParams;
  const { ctx } = await projectPage(projectId);
  const data = await getWorkflowDefinition(ctx, { projectId, name, version: v ? Number(v) : undefined });
  if (!data.row) notFound();
  const versions = (await listDefinitions(ctx, { projectId })).workflows.find((w) => w.name === name)?.versions ?? [];
  const latest = versions[0]?.version;
  const old = data.row.version !== latest;
  return (
    <>
      <p className="back"><Link href={`/p/${projectId}/setup/rules`}>← Checklists and record types</Link></p>
      <div className="page-head">
        <div>
          <h1>{data.row.definition.title}</h1>
          <p className="sub">Record type · version {data.row.version}{old ? ' (an older version, read only)' : ''}</p>
        </div>
      </div>
      <div className="grid-side">
        <WorkflowEditor key={data.row.version} projectId={projectId} initial={data.row.definition} version={data.row.version}
          canEdit={data.canEdit && !old} recordsUsingIt={data.recordsUsingIt} />
        <aside className="section">
          <h2>Versions</h2>
          <ul className="versions">
            {versions.map((x) => (
              <li key={x.version} className={x.version === data.row!.version ? 'current' : undefined}>
                <Link href={`/p/${projectId}/setup/workflows/${name}${x.version === latest ? '' : `?v=${x.version}`}`}>v{x.version}</Link>
                <span className="hint"> · {x.by ?? 'config file'} · <Time value={x.created_at} mode="date" /></span>
                {x.note && <div className="hint">{x.note}</div>}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </>
  );
}
