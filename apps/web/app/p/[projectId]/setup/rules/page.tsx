import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { listDefinitions } from '@/lib/services/definitions';
import { Time } from '@/components/Time';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Checklists and record types' };

export default async function Setup({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const { canEdit, workflows, checklists } = await listDefinitions(ctx, { projectId });
  const who = (by: string | null) => by ?? 'config file';
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Checklists and record types</h1>
          <p className="sub">The record types and checklists the assistant uses. A change is saved as a new version: records and checklists already started keep the version they began with.</p>
        </div>
        {canEdit && <Link className="btn" href={`/p/${projectId}/setup/checklists/new`}>New checklist</Link>}
      </div>
      <div className="grid2">
        <section className="section">
          <h2>Checklists</h2>
          <table>
            <thead><tr><th>Checklist</th><th>Done on</th><th>Steps</th><th>Version</th></tr></thead>
            <tbody>
              {checklists.map((c) => (
                <tr key={c.name}>
                  <td><Link href={`/p/${projectId}/setup/checklists/${c.name}`}><strong>{c.title}</strong></Link>
                    {c.latest.definition.description && <div className="hint">{c.latest.definition.description}</div>}</td>
                  <td>{(c.latest.definition.scope ?? 'asset') === 'location' ? 'A room' : `A ${c.latest.definition.applies_to?.asset_type ?? 'asset'}`}</td>
                  <td>{c.latest.definition.steps.length}</td>
                  <td>v{c.latest.version}<div className="hint">{who(c.latest.by)} · <Time value={c.latest.created_at} mode="date" /></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="section">
          <h2>Record types</h2>
          <table>
            <thead><tr><th>Type</th><th>Statuses</th><th>Version</th></tr></thead>
            <tbody>
              {workflows.map((w) => (
                <tr key={w.name}>
                  <td><Link href={`/p/${projectId}/setup/workflows/${w.name}`}><strong>{w.title}</strong></Link>
                    {w.latest.definition.description && <div className="hint">{w.latest.definition.description}</div>}</td>
                  <td>{Object.keys(w.latest.definition.statuses).length}</td>
                  <td>v{w.latest.version}<div className="hint">{who(w.latest.by)} · <Time value={w.latest.created_at} mode="date" /></div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      {!canEdit && <p className="hint" style={{ marginTop: 16 }}>Only a reviewer or admin can change these.</p>}
    </>
  );
}
