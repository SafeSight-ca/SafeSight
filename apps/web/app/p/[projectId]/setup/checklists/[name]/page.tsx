import Link from 'next/link';
import { notFound } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { getChecklistDefinition, listDefinitions } from '@/lib/services/definitions';
import type { ChecklistDefinition } from '@/lib/services/checklists';
import { ChecklistEditor } from '@/components/ChecklistEditor';
import { Time } from '@/components/Time';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Checklist' };

const BLANK: ChecklistDefinition = {
  checklist: '', version: 1, title: '', applies_to: { asset_type: 'door' },
  steps: [{ id: 'new_step', text: '', ask: '', answer: 'pass_fail', photo: 'on_fail' }],
};

export default async function ChecklistSetup({ params, searchParams }: { params: Promise<{ projectId: string; name: string }>; searchParams: Promise<{ v?: string }> }) {
  const { projectId, name } = await params;
  const { v } = await searchParams;
  const { ctx } = await projectPage(projectId);
  const isNew = name === 'new';
  const data = await getChecklistDefinition(ctx, { projectId, name: isNew ? undefined : name, version: v ? Number(v) : undefined });
  if (!isNew && !data.row) notFound();
  if (isNew && !data.canEdit) notFound();
  const versions = isNew ? [] : (await listDefinitions(ctx, { projectId })).checklists.find((c) => c.name === name)?.versions ?? [];
  const latest = versions[0]?.version;
  const oldVersion = !!data.row && data.row.version !== latest;
  return (
    <>
      <p className="back"><Link href={`/p/${projectId}/setup/rules`}>← Checklists and record types</Link></p>
      <div className="page-head">
        <div>
          <h1>{isNew ? 'New checklist' : data.row!.definition.title}</h1>
          <p className="sub">{isNew ? 'Steps the assistant asks one at a time on the glasses.' : `Version ${data.row!.version}${oldVersion ? ' (an older version, read only)' : ''}`}</p>
        </div>
      </div>
      <div className="grid-side">
        <ChecklistEditor key={`${name}-${data.row?.version ?? 0}`} projectId={projectId} isNew={isNew} canEdit={data.canEdit && !oldVersion}
          initial={data.row?.definition ?? BLANK} version={data.row?.version ?? null} recordTypes={data.recordTypes} assetTypes={data.assetTypes.length ? data.assetTypes : ['door']} />
        {!isNew && (
          <aside className="section">
            <h2>Versions</h2>
            <ul className="versions">
              {versions.map((x) => (
                <li key={x.version} className={x.version === data.row!.version ? 'current' : undefined}>
                  <Link href={`/p/${projectId}/setup/checklists/${name}${x.version === latest ? '' : `?v=${x.version}`}`}>v{x.version}</Link>
                  <span className="hint"> · {x.by ?? 'config file'} · <Time value={x.created_at} mode="date" /></span>
                  {x.note && <div className="hint">{x.note}</div>}
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </>
  );
}
