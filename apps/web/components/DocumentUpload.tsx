'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { finishDocumentUpload, startDocumentUpload } from '@/app/p/[projectId]/documents/actions';

const TYPES = [['specification', 'Specification'], ['hardware_schedule', 'Hardware schedule'], ['drawing', 'Drawing'], ['manual', 'Manual'], ['procedure', 'Procedure'], ['other', 'Other']] as const;
const ACCEPT: Record<string, string> = { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown' };

/** Reviewers add a document or a new revision. The file goes straight to storage, then is read into passages. */
export function DocumentUpload({ projectId, titles }: { projectId: string; titles: string[] }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const isNewRevision = titles.some((t) => t.toLowerCase() === title.trim().toLowerCase());

  function pick(f: File | null) {
    setFile(f);
    setMsg(null);
    if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!file) return;
    const data = new FormData(e.currentTarget);
    const contentType = file.type || ACCEPT[file.name.split('.').pop()?.toLowerCase() ?? ''] || '';
    setMsg(null);
    try {
      setBusy('Uploading…');
      const start = await startDocumentUpload(projectId, contentType);
      if (!start.ok) throw new Error(start.message);
      const put = await fetch(start.uploadUrl, { method: 'PUT', headers: { 'content-type': contentType, 'x-upsert': 'false' }, body: file });
      if (!put.ok) throw new Error(`Upload failed (${put.status}).`);
      setBusy('Reading the document…');
      const done = await finishDocumentUpload({
        projectId, fileRef: start.fileRef, contentType, title: title.trim(),
        revision: String(data.get('revision') ?? ''), docType: String(data.get('docType') ?? 'other'),
      });
      if (!done.ok) throw new Error(done.message);
      setMsg({ ok: true, text: `Added: ${done.pages} page${done.pages > 1 ? 's' : ''}, ${done.passages} search passages.${done.replaced ? ` ${done.replaced} is now superseded and no longer searched.` : ''}` });
      form.current?.reset();
      setFile(null);
      setTitle('');
      router.refresh();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card section">
      <h2>Add a document</h2>
      <form ref={form} className="stack" onSubmit={submit}>
        <label className="field">File (PDF or text)
          <input type="file" accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown" required onChange={(e) => pick(e.target.files?.[0] ?? null)} />
        </label>
        <label className="field">Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} list="doc-titles" required placeholder="Door Hardware Schedule" />
          <datalist id="doc-titles">{titles.map((t) => <option key={t} value={t} />)}</datalist>
        </label>
        {isNewRevision && <div className="msg wait">This is a new revision of “{title.trim()}”. The current revision will be superseded.</div>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label className="field">Revision<input name="revision" required placeholder="Rev D" /></label>
          <label className="field">Type
            <select name="docType" defaultValue="specification">{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          </label>
        </div>
        <button type="submit" className="primary" disabled={!file || !!busy}>{busy ?? 'Add document'}</button>
        {msg && <div className={`msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</div>}
        <p className="hint" style={{ margin: 0 }}>Text PDFs only for now: scanned drawings have no text to search.</p>
      </form>
    </section>
  );
}
