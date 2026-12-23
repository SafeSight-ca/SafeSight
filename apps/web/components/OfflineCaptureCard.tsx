'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { dismissCaptureAction, fileCaptureAction } from '@/app/p/[projectId]/offline/actions';

export interface CaptureView {
  id: string; photoUrl: string | null; said: string | null; hasVoice: boolean; taken: string; arrived: string;
  by: string | null; place: string | null; locationId: string | null; assetId: string | null; assetTag: string | null; imported: boolean;
}

/** One capture made with no signal that nobody has filed yet: make a draft from it, or dismiss it. */
export function OfflineCaptureCard({ projectId, c, places, assets, types }: {
  projectId: string; c: CaptureView;
  places: Array<{ id: string; path: string }>; assets: Array<{ id: string; locationId: string; tag: string }>; types: Array<{ type: string; title: string }>;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<'idle' | 'file' | 'dismiss'>('idle');
  const [type, setType] = useState(types[0]?.type ?? 'deficiency');
  const [place, setPlace] = useState(c.locationId ?? '');
  const [asset, setAsset] = useState(c.assetId ?? '');
  const [text, setText] = useState(c.said ?? '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const file = async () => {
    if (!place) { setErr('Choose where this was taken.'); return; }
    setBusy(true); setErr(null);
    const out = await fileCaptureAction(projectId, { captureId: c.id, type, locationId: place, assetId: asset || undefined, description: text });
    setBusy(false);
    if (!out.ok) setErr(out.message);
    else if (out.recordId) router.push(`/records/${out.recordId}`);
  };
  const dismiss = async () => {
    setBusy(true); setErr(null);
    const out = await dismissCaptureAction(projectId, { captureId: c.id, reason });
    setBusy(false);
    if (!out.ok) setErr(out.message);
  };

  return (
    <div className="hazard-item suggestion">
      {c.photoUrl ? (
        <a className="hazard-photo big" href={c.photoUrl} target="_blank" rel="noreferrer"><img src={c.photoUrl} alt="" /></a>
      ) : <div className="hazard-photo big thumb">No photo</div>}
      <div className="suggestion-body">
        <div className="hazard-title">{c.said ? `“${c.said}”` : c.hasVoice ? 'Voice note (no text yet)' : 'Photo only, no words'}</div>
        <p className="hint">
          Taken {c.taken}{c.by ? ` by ${c.by}` : ''} · arrived {c.arrived} · {c.place ? `${c.place}${c.assetTag ? `, ${c.assetTag}` : ''}` : 'room not chosen'}
          {c.imported && ' · imported from the glasses'}
        </p>
        {mode === 'idle' && (
          <div className="actions">
            <button className="primary" onClick={() => setMode('file')}>Make a draft</button>
            <button onClick={() => setMode('dismiss')}>Dismiss</button>
          </div>
        )}
        {mode === 'file' && (
          <div className="form">
            <label>Type <select value={type} onChange={(e) => setType(e.target.value)}>{types.map((t) => <option key={t.type} value={t.type}>{t.title}</option>)}</select></label>
            <label>Where <select value={place} onChange={(e) => { setPlace(e.target.value); setAsset(''); }}>
              <option value="">Choose…</option>{places.map((p) => <option key={p.id} value={p.id}>{p.path}</option>)}
            </select></label>
            {place && assets.some((a) => a.locationId === place) && (
              <label>Door or item <select value={asset} onChange={(e) => setAsset(e.target.value)}>
                <option value="">None</option>{assets.filter((a) => a.locationId === place).map((a) => <option key={a.id} value={a.id}>{a.tag}</option>)}
              </select></label>
            )}
            <label>What is wrong <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} /></label>
            <div className="actions">
              <button className="primary" disabled={busy} onClick={file}>{busy ? 'Saving…' : 'Save draft'}</button>
              <button disabled={busy} onClick={() => setMode('idle')}>Cancel</button>
            </div>
          </div>
        )}
        {mode === 'dismiss' && (
          <div className="form">
            <label>Why (optional) <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Test photo, already reported…" /></label>
            <div className="actions">
              <button className="primary" disabled={busy} onClick={dismiss}>{busy ? 'Saving…' : 'Dismiss'}</button>
              <button disabled={busy} onClick={() => setMode('idle')}>Cancel</button>
            </div>
          </div>
        )}
        {err && <p className="hint bad-text" role="alert">{err}</p>}
      </div>
    </div>
  );
}
