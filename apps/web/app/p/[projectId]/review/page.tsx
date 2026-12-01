import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { listRecords } from '@/lib/services/records';
import { Empty, RecordCard } from '@/components/Bits';

export const dynamic = 'force-dynamic';

const VIEWS = { open: 'Open', closed: 'Closed', all: 'All' } as const;
export const metadata = { title: 'Work' };

export default async function ReviewQueue({ params, searchParams }: {
  params: Promise<{ projectId: string }>; searchParams: Promise<{ view?: string; location?: string; asset?: string }>;
}) {
  const { projectId } = await params;
  const sp = await searchParams;
  const view = (sp.view && sp.view in VIEWS ? sp.view : 'open') as keyof typeof VIEWS;
  const { ctx, project } = await projectPage(projectId);
  const { records } = await listRecords(ctx, {
    projectId, withPhotos: true, openOnly: view === 'open', locationId: sp.location, assetId: sp.asset,
  });
  const shown = view === 'closed' ? records.filter((r) => r.phase === 'done' || r.phase === 'terminal') : records;
  const isReviewer = project.role === 'reviewer' || project.role === 'admin';
  const decide = shown.filter((r) => r.needsDecision && isReviewer);
  const rest = shown.filter((r) => !(r.needsDecision && isReviewer));
  const filtered = sp.location || sp.asset;
  const qs = (v: string) => `?view=${v}${sp.location ? `&location=${sp.location}` : ''}${sp.asset ? `&asset=${sp.asset}` : ''}`;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{view === 'open' ? (isReviewer ? 'To review' : 'My open records') : project.role === 'assignee' ? 'My records' : 'All records'}</h1>
          <p className="sub">
            {view === 'open'
              ? (isReviewer ? 'Issues from the field. Decide, assign, and verify repairs.' : 'The records you captured or were assigned that are still open.')
              : 'Every record, open and closed. Open one to see its photos and history, or download its PDF.'}
            {filtered && <> · Filtered by place. <Link href={`/p/${projectId}/review?view=${view}`}>Clear filter</Link></>}
          </p>
        </div>
        {view !== 'open' && (
          <div className="tabs">
            {(['all', 'closed'] as const).map((k) => <Link key={k} href={qs(k)} className={k === view ? 'on' : undefined}>{k === 'all' ? 'All' : 'Only closed'}</Link>)}
          </div>
        )}
      </div>

      {isReviewer && view !== 'closed' && (
        <section className="section">
          <h3 className={decide.length ? 'attention' : undefined}>Needs your decision ({decide.length})</h3>
          {decide.length
            ? <div className="list">{decide.map((r) => <RecordCard key={r.id} r={r} attention />)}</div>
            : <Empty title="Nothing waiting for your review">New items from the field appear here.</Empty>}
        </section>
      )}
      <section className="section">
        <h3>{isReviewer && view !== 'closed' ? `Waiting on the field (${rest.length})` : `Records (${rest.length})`}</h3>
        {rest.length ? <div className="list">{rest.map((r) => <RecordCard key={r.id} r={r} />)}</div> : <Empty title="No records here" />}
      </section>
    </>
  );
}
