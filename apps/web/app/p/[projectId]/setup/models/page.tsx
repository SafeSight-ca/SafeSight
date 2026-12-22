import Link from 'next/link';
import { notFound } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { modelStatuses } from '@/lib/services/hazard-models';
import { ModelSwitch } from '@/components/ModelSwitch';
import { Time } from '@/components/Time';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'AI models' };

export default async function AiModels({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx, project } = await projectPage(projectId);
  if (project.role !== 'reviewer' && project.role !== 'admin') notFound();
  const { canEdit, models } = await modelStatuses(ctx, { projectId });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>AI models</h1>
          <p className="sub">Choose which models check new photos for hazards in this project. Each model that is on checks every new photo.</p>
        </div>
        <Link className="btn" href={`/p/${projectId}/ai?view=accuracy`}>Compare accuracy</Link>
      </div>
      <section className="section">
        <div className="table-wrap"><table className="table">
          <thead><tr><th>Model</th><th>Check new photos</th><th>Status</th><th>Photos checked</th><th>Average time</th><th>Last check</th></tr></thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.key}>
                <td><strong>{m.label}</strong><div className="hint">{m.about}</div></td>
                <td>
                  <ModelSwitch projectId={projectId} modelKey={m.key} label={m.label} enabled={m.enabled} canEdit={canEdit} />
                  {m.changedAt && <div className="hint">{m.changedBy ?? 'Someone'}, <Time value={m.changedAt} mode="relative" /></div>}
                </td>
                <td>
                  {m.ready ? <span className="pill done">Ready</span> : <span className="pill bad">{m.runsOn === 'app' ? 'Off in settings' : 'Not connected'}</span>}
                  {!m.ready && <div className="hint">{m.runsOn === 'app' ? 'HAZARD_CHECKS=on in Vercel turns it on.' : 'The Spark has not asked for photos lately.'}</div>}
                </td>
                <td>{m.photos}{m.failed > 0 && <div className="hint bad-text">{m.failed} failed</div>}</td>
                <td>{m.avgSeconds ? `${m.avgSeconds} s` : '—'}</td>
                <td><Time value={m.lastCheckAt} mode="relative" />{m.lastError && <div className="hint bad-text">{m.lastError.slice(0, 120)}</div>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p className="hint">
          Off stops checks of new photos. Suggestions already made stay in the list. A Spark model you turn on also checks photos from the last day.
          Safi still uses Claude when a worker asks &ldquo;check this area&rdquo;, even when Claude is off here.
        </p>
        {!models.some((m) => m.enabled && m.ready) && <p className="hint bad-text">No model is checking new photos in this project now.</p>}
        {!canEdit && <p className="hint">Only an admin can turn models on or off.</p>}
      </section>
    </>
  );
}
