import Link from 'next/link';
import { notFound } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { modelStatuses } from '@/lib/services/hazard-models';
import { ModelSwitch } from '@/components/ModelSwitch';
import { WatchModeSetting } from '@/components/WatchModeSetting';
import { watchOverview } from '@/lib/services/watch-mode';
import { Time } from '@/components/Time';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'AI models' };

export default async function AiModels({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx, project } = await projectPage(projectId);
  if (project.role !== 'reviewer' && project.role !== 'admin') notFound();
  const { canEdit, models } = await modelStatuses(ctx, { projectId });
  const watch = await watchOverview(ctx, { projectId });
  const best = [...watch.gate.models].sort((a, b) => b.decided - a.decided)[0];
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

      <section className="section">
        <h2>Watch mode</h2>
        <p className="sub">
          In Watch mode, Safi also speaks up on her own: after a worker&rsquo;s photo, she may say &ldquo;I see a possible open edge. Should I report it?&rdquo;
          At most one hazard per photo, only medium or high risk. Each worker turns it on or off for themselves (&ldquo;Safi, watch mode on&rdquo;, or the switch on the phone).
        </p>
        <div className="table-wrap"><table className="table">
          <tbody>
            <tr>
              <th>Allowed on this project</th>
              <td><WatchModeSetting projectId={projectId} allowed={watch.allowed} gatePassed={watch.gate.passed} canEdit={watch.canEdit} /></td>
            </tr>
            <tr>
              <th>Watch mode gate</th>
              <td>
                {watch.gate.passed ? <span className="pill done">Passed</span> : <span className="pill active">Not yet</span>}
                <div className="hint">
                  A model passes with at least {watch.gate.gate.decided} suggestions decided and {Math.round(watch.gate.gate.right * 100)}% right.
                  {best ? ` Closest now: ${best.model} (${best.level}), ${best.decided} decided, ${Math.round(best.right * 100)}% right.` : ' No suggestions decided yet.'}
                  {' '}<Link href={`/p/${projectId}/ai?view=accuracy`}>See accuracy</Link>
                </div>
              </td>
            </tr>
            <tr>
              <th>On now</th>
              <td>{watch.onNow.length ? watch.onNow.map((p) => p.name).join(', ') : 'Nobody'}</td>
            </tr>
          </tbody>
        </table></div>
        {watch.changes.length > 0 && (
          <>
            <h3>Latest changes</h3>
            <ul>
              {watch.changes.map((c, i) => (
                <li key={i}><Time value={c.at} mode="relative" />: {c.who ? `${c.who} ${c.what}` : `Watch mode ${c.what}`}{c.by && c.by !== c.who ? ` (by ${c.by})` : ''}</li>
              ))}
            </ul>
          </>
        )}
        <p className="hint">Safi never says a place is safe. A worker&rsquo;s &ldquo;no&rdquo; on a high-risk hazard still reaches the supervisors&rsquo; list. Stopping Watch mode turns it off for everyone.</p>
      </section>
    </>
  );
}
