import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { listRuns } from '@/lib/services/checklists';
import { Empty } from '@/components/Bits';
import { Time } from '@/components/Time';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Checklists' };

export default async function Checklists({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const { runs } = await listRuns(ctx, { projectId });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Checklists</h1>
          <p className="sub">Crews work through these by voice on the glasses. A failed step becomes a draft in the review queue.</p>
        </div>
      </div>
      <section className="section">
        {runs.length === 0 ? <Empty title="No checklists yet">Say “start the door checklist” at a door to begin one.</Empty> : (
          <table>
            <thead><tr><th>Checklist</th><th>Where</th><th>Progress</th><th>Failed</th><th>Started</th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`/checklists/${r.id}`}><strong>{r.title}</strong></Link>
                    {r.assetTag && <span className="pill tag" style={{ marginLeft: 8 }}>{r.assetTag}</span>}
                  </td>
                  <td>{r.locationPath}</td>
                  <td>
                    <div className="meter" aria-label={`${r.progress.done} of ${r.progress.total} steps`}><span style={{ width: `${(100 * r.progress.done) / r.progress.total}%` }} /></div>
                    <div className="hint">{r.status === 'completed' ? <>Complete · <Time value={r.completedAt!} /></> : `${r.progress.done} of ${r.progress.total} steps`}</div>
                  </td>
                  <td>{r.fails ? <span className="pill bad">{r.fails} failed</span> : <span className="hint">None</span>}</td>
                  <td><Time value={r.startedAt} />{r.startedBy && <div className="hint">{r.startedBy}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
