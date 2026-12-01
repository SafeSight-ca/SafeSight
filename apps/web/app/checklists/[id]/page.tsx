import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { getRun, type StepView } from '@/lib/services/checklists';
import { getMe } from '@/lib/services/me';
import { Shell } from '@/components/Shell';
import { Time } from '@/components/Time';
import { ReportLink } from '@/components/ReportLink';

export const dynamic = 'force-dynamic';

const RESULT: Record<string, [string, string]> = {
  pass: ['Pass', 'done'], fail: ['Fail', 'bad'], na: ['Not applicable', 'terminal'], done: ['Done', 'done'],
};

function limits(s: StepView) {
  if (s.answer !== 'reading') return null;
  const u = s.unit ? ` ${s.unit}` : '';
  if (s.min !== undefined && s.max !== undefined) return `${s.min}–${s.max}${u}`;
  if (s.min !== undefined) return `${s.min}${u} or more`;
  if (s.max !== undefined) return `${s.max}${u} or less`;
  return null;
}

export default async function ChecklistRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireSession();
  let run: Awaited<ReturnType<typeof getRun>>;
  try {
    run = await getRun(ctx, { runId: id });
  } catch (e) {
    if (e instanceof AppError && (e.code === 'NOT_FOUND' || e.code === 'NOT_ALLOWED')) notFound();
    throw e;
  }
  const me = await getMe(ctx);
  const project = me.projects.find((p) => p.id === run.projectId);
  return (
    <Shell projectId={run.projectId} projectName={project?.name} userName={me.user.name} role={project?.role} projects={me.projects as Array<{ id: string; name: string; role: string }>}>
      <p className="back"><Link href={`/p/${run.projectId}/checklists`}>← Checklists</Link></p>
      <div className="page-head">
        <div>
          <h1>{run.title} {run.assetTag && <span className="pill tag">{run.assetTag}</span>}</h1>
          <p className="sub">
            {run.locationPath} · started <Time value={run.startedAt} />{run.startedBy ? ` by ${run.startedBy}` : ''}
            {run.completedAt && <> · completed <Time value={run.completedAt} /></>}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className={`pill ${run.status === 'completed' ? 'done' : 'active'}`}>
            {run.status === 'completed' ? 'Complete' : `${run.progress.done} of ${run.progress.total} steps`}
          </span>
          <ReportLink href={`/checklists/${run.id}/report`} />
        </div>
      </div>
      <section className="section">
        <ol className="steps">
          {run.steps.map((s) => {
            const [label, kind] = s.result ? RESULT[s.result] : s.id === run.next?.id ? ['Next', 'initial'] : ['Not answered', 'terminal'];
            const lim = limits(s);
            return (
              <li key={s.id} className={s.result ? undefined : s.id === run.next?.id ? 'next' : 'todo'}>
                <div className="step-head">
                  <span className="n">{s.n}</span>
                  <div className="step-text">
                    <strong>{s.text}</strong>
                    {lim && <div className="hint">Limit: {lim}</div>}
                  </div>
                  <span className={`pill ${kind}`}>{label}</span>
                </div>
                {s.result && (
                  <div className="step-body">
                    {s.value != null && <div>Reading: <strong>{s.value}{s.unit ? ` ${s.unit}` : ''}</strong></div>}
                    {s.note && <div>{s.note}</div>}
                    {s.photoUrl && <a href={s.photoUrl} target="_blank" rel="noreferrer"><img className="thumb" src={s.photoUrl} alt={`Photo for step ${s.n}`} /></a>}
                    {s.recordId && <div><Link href={`/records/${s.recordId}`}>Open the deficiency made from this step →</Link></div>}
                    <div className="hint">{s.answeredBy ?? 'Someone'} · <Time value={s.answeredAt!} />{s.corrected ? ' · corrected' : ''}</div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </Shell>
  );
}
