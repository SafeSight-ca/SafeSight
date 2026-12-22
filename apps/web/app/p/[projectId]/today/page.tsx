import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { listActions, shiftSummary } from '@/lib/services/dashboard';
import { listRecords } from '@/lib/services/records';
import { listRuns } from '@/lib/services/checklists';
import { ShiftActivity } from '@/components/ShiftActivity';
import { hazardSummary } from '@/lib/services/hazards';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Today' };

/** The first page: what needs attention now, then what happened in the last hours. */
export default async function Today({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ hours?: string }> }) {
  const { projectId } = await params;
  const hours = Number((await searchParams).hours) || 12;
  const { ctx, project, me } = await projectPage(projectId);
  const isReviewer = project.role === 'reviewer' || project.role === 'admin';
  const [{ records }, { actions }, { runs }, s] = await Promise.all([
    listRecords(ctx, { projectId, openOnly: true }),
    listActions(ctx, { projectId, status: 'open' }),
    listRuns(ctx, { projectId }),
    shiftSummary(ctx, { projectId, sinceHours: hours }),
  ]);
  const ai = isReviewer ? await hazardSummary(ctx, { projectId }) : null;
  const decide = records.filter((r) => r.needsDecision).length;
  const overdue = actions.filter((a) => a.overdue).length;
  const running = runs.filter((r) => r.status === 'in_progress').length;
  const base = `/p/${projectId}`;
  const tiles = [
    ...(isReviewer ? [{ n: decide, label: 'waiting for your decision', href: `${base}/review`, hot: decide > 0 }] : []),
    { n: records.length, label: isReviewer ? 'open records' : 'of your records are open', href: `${base}/review` },
    { n: actions.length, label: isReviewer ? 'open repair jobs' : 'repair jobs for you', href: `${base}/actions`, sub: overdue ? `${overdue} overdue` : undefined, hot: overdue > 0 },
    { n: running, label: 'checklists in progress', href: `${base}/checklists` },
    ...(ai && (ai.waiting > 0 || ai.checkedLastDay > 0) ? [{
      n: ai.waiting, label: 'AI suggestions waiting', href: `${base}/ai`, hot: ai.high > 0,
      sub: [ai.high ? `${ai.high} high risk` : '', ai.overnight ? `${ai.overnight} from the overnight check` : ''].filter(Boolean).join(' · ') || undefined,
    }] : []),
  ];
  const first = (me.user.name ?? '').split(' ')[0];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{first ? `Hello, ${first}` : 'Today'}</h1>
          <p className="sub">{project.name}: what needs attention, and what happened lately.</p>
        </div>
      </div>
      <div className="tiles">
        {tiles.map((t) => (
          <Link key={t.label} href={t.href} className={`tile${t.hot ? ' hot' : ''}`}>
            <span className="tile-n">{t.n}</span>
            <span className="tile-label">{t.label}</span>
            {t.sub && <span className="tile-sub">{t.sub}</span>}
          </Link>
        ))}
      </div>
      <section className="section">
        <div className="page-head" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>What happened: last {s.sinceHours < 48 ? `${s.sinceHours} hours` : `${s.sinceHours / 24} days`}</h2>
          <div className="tabs">{[12, 24, 72, 168].map((h) => <Link key={h} href={`?hours=${h}`} className={h === s.sinceHours ? 'on' : undefined}>{h < 48 ? `${h} h` : `${h / 24} days`}</Link>)}</div>
        </div>
        <ShiftActivity s={s} />
      </section>
    </>
  );
}
