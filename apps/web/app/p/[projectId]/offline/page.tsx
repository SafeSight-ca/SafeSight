import { notFound } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { listOfflineCaptures, localTime, recordTypesFor } from '@/lib/services/offline';
import { listLocations, locationPaths } from '@/lib/services/places';
import { Empty } from '@/components/Bits';
import { OfflineCaptureCard } from '@/components/OfflineCaptureCard';
import { ago } from '@/components/AlertList';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Offline captures' };

/** Supervisors: photos and notes taken with no signal that nobody has filed yet. */
export default async function OfflineCaptures({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx, project } = await projectPage(projectId);
  if (project.role !== 'reviewer' && project.role !== 'admin') notFound();
  const [{ items }, places, types] = await Promise.all([listOfflineCaptures(ctx, { projectId }), listLocations(ctx, { projectId }), recordTypesFor(ctx, { projectId })]);
  const locIds = (places.locations as Array<{ id: string }>).map((l) => l.id);
  const paths = await locationPaths(ctx.db, locIds);
  const placeOptions = locIds.map((id) => ({ id, path: paths.get(id) ?? '' })).sort((a, b) => a.path.localeCompare(b.path));
  const assets = (places.assets as Array<{ id: string; location_id: string; tag: string }>).map((a) => ({ id: a.id, locationId: a.location_id, tag: a.tag }));
  const views = [];
  for (const c of items) {
    views.push({
      id: c.id, photoUrl: c.photo_url, said: c.transcript?.trim() || null, hasVoice: !!c.voice_evidence_id,
      taken: await localTime(ctx.db, projectId, c.captured_at), arrived: ago(c.created_at),
      by: c.user_name, place: c.place, locationId: c.location_id, assetId: c.asset_id, assetTag: c.asset_tag, imported: c.source === 'import',
    });
  }
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Offline captures</h1>
          <p className="sub">
            Photos and notes taken with no signal, sent when the phone was back online. Safi goes through them with the worker;
            the ones still here were not filed yet. Make a draft from one, or dismiss it.
          </p>
        </div>
      </div>
      <section className="section">
        {views.length
          ? views.map((c) => <OfflineCaptureCard key={c.id} projectId={projectId} c={c} places={placeOptions} assets={assets} types={types} />)
          : <Empty title="Nothing waiting">Every offline capture is on a record or dismissed.</Empty>}
      </section>
    </>
  );
}
