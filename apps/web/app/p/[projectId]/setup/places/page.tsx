import { projectPage } from '@/lib/page-context';
import { listPlaces } from '@/lib/services/project-setup';
import { PlacesEditor } from '@/components/PlacesEditor';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Places and items' };

export default async function Places({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const data = await listPlaces(ctx, { projectId });
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Places and items</h1>
          <p className="sub">{data.counts.locations} places, {data.counts.assets} items. Items are anything with a tag: doors, windows, panels, equipment. Each has its own QR code.</p>
        </div>
      </div>
      <PlacesEditor projectId={projectId} roots={data.roots} types={data.types} canEdit={data.canEdit} />
    </>
  );
}
