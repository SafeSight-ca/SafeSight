import { projectPage } from '@/lib/page-context';
import { listDocuments } from '@/lib/services/documents';
import { Empty } from '@/components/Bits';
import { Time } from '@/components/Time';
import { DocumentUpload } from '@/components/DocumentUpload';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Documents' };

const TYPE_LABEL: Record<string, string> = {
  hardware_schedule: 'Hardware schedule', specification: 'Specification', drawing: 'Drawing', manual: 'Manual', procedure: 'Procedure', other: 'Other',
};

export default async function Documents({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { ctx } = await projectPage(projectId);
  const { documents, canUpload } = await listDocuments(ctx, { projectId });
  const titles = [...new Set(documents.map((d) => d.title))];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          <p className="sub">The assistant answers only from current revisions, and says which one it used.</p>
        </div>
      </div>
      <div className={canUpload ? 'grid2' : undefined}>
        <section className="section">
          {documents.length === 0 ? <Empty title="No documents yet">Upload specifications and schedules so the assistant can answer from them.</Empty> : (
            <table>
              <thead><tr><th>Document</th><th>Revision</th><th>Search</th><th>Added</th></tr></thead>
              <tbody>
                {documents.map((d) => (
                  <tr key={d.id} className={d.status === 'superseded' ? 'superseded' : undefined}>
                    <td>
                      {d.has_file ? <a href={`/documents/${d.id}/file`} target="_blank" rel="noreferrer">{d.title}</a> : <strong>{d.title}</strong>}
                      <div className="hint">{TYPE_LABEL[d.doc_type] ?? d.doc_type}{d.page_count ? ` · ${d.page_count} page${d.page_count > 1 ? 's' : ''}` : ''}</div>
                    </td>
                    <td>{d.revision} <span className={`pill ${d.status === 'current' ? 'done' : 'terminal'}`} style={{ marginLeft: 6 }}>{d.status === 'current' ? 'Current' : 'Superseded'}</span></td>
                    <td>{d.status === 'current' ? `${d.chunks} passage${d.chunks === 1 ? '' : 's'}` : <span className="hint">Not searched</span>}</td>
                    <td><Time value={d.uploaded_at} mode="date" />{d.uploaded_by_name && <div className="hint">{d.uploaded_by_name}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        {canUpload && <DocumentUpload projectId={projectId} titles={titles} />}
      </div>
    </>
  );
}
