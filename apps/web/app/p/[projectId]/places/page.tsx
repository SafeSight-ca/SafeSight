import Link from 'next/link';
import { projectPage } from '@/lib/page-context';
import { listLocations } from '@/lib/services/places';
import { openCounts } from '@/lib/services/dashboard';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Places' };

interface Loc { id: string; parent_id: string | null; kind: string; name: string; qr_code: string | null }
interface Asset { id: string; location_id: string; tag: string; type: string }

export default async function Places({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const [{ locations, assets }, counts] = await Promise.all([listLocations(ctx, { projectId }), openCounts(ctx, { projectId })]);
  const locs = locations as Loc[];
  const children = (pid: string | null) => locs.filter((l) => l.parent_id === pid);
  const assetsIn = (lid: string) => (assets as Asset[]).filter((a) => a.location_id === lid);
  const total = (lid: string): number => (counts.byLocation[lid] ?? 0) + children(lid).reduce((s, c) => s + total(c.id), 0);

  const Node = ({ l }: { l: Loc }) => {
    const n = total(l.id);
    return (
      <li>
        <Link href={`/p/${projectId}/review?location=${l.id}`}><strong>{l.name}</strong></Link>
        <span className="hint"> · {l.kind}{l.qr_code ? ` · QR ${l.qr_code}` : ''}</span>
        {n > 0 && <span className="count" title="open records">{n}</span>}
        {(children(l.id).length > 0 || assetsIn(l.id).length > 0) && (
          <ul>
            {children(l.id).map((c) => <Node key={c.id} l={c} />)}
            {assetsIn(l.id).map((a) => (
              <li key={a.id}>
                <Link href={`/p/${projectId}/review?view=all&asset=${a.id}`}><span className="pill tag">{a.tag}</span></Link>
                <span className="hint"> {a.type}</span>
                {(counts.byAsset[a.id] ?? 0) > 0 && <span className="count">{counts.byAsset[a.id]}</span>}
              </li>
            ))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <>
      <div className="page-head">
        <div><h1>Places</h1><p className="sub">What is open in each place and on each item. Click to see the records. To add or change places, use Setup.</p></div>
      </div>
      <div className="card"><ul className="tree">{children(null).map((l) => <Node key={l.id} l={l} />)}</ul></div>
    </>
  );
}
