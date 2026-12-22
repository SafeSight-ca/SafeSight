'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { acceptAction, dismissAction } from '@/app/p/[projectId]/ai/actions';

export interface SuggestionView {
  id: string; hazardLabel: string; risk: 'low' | 'medium' | 'high'; certainty: 'possible' | 'likely'; reason: string;
  box: { x: number; y: number; w: number; h: number } | null; photoUrl: string | null; place: string | null; hasPlace: boolean;
  when: string; by: string | null; model: string; linkedRecordId: string | null;
}

const RISK = { high: 'High risk', medium: 'Medium risk', low: 'Low risk' } as const;
const REASONS = [
  ['not_a_hazard', 'Not a hazard'], ['already_handled', 'Already handled'], ['wrong_place', 'Wrong place or item'],
  ['duplicate', 'Already reported'], ['other', 'Other'],
] as const;

/** One AI suggestion, with Accept (it becomes a safety observation draft) and Dismiss (with a reason). */
export function SuggestionCard({ projectId, s, places }: { projectId: string; s: SuggestionView; places: Array<{ id: string; path: string }> }) {
  const router = useRouter();
  const [mode, setMode] = useState<'idle' | 'accept' | 'dismiss'>('idle');
  const [risk, setRisk] = useState(s.risk);
  const [text, setText] = useState(s.reason);
  const [place, setPlace] = useState('');
  const [reason, setReason] = useState<(typeof REASONS)[number][0]>('not_a_hazard');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const accept = async () => {
    if (!s.hasPlace && !place) { setErr('Choose where this is.'); return; }
    setBusy(true); setErr(null);
    const out = await acceptAction(projectId, { suggestionId: s.id, riskLevel: risk, description: text, locationId: place || undefined });
    setBusy(false);
    if (!out.ok) setErr(out.message);
    else if (out.recordId) router.push(`/records/${out.recordId}`);
  };
  const dismiss = async () => {
    setBusy(true); setErr(null);
    const out = await dismissAction(projectId, { suggestionId: s.id, reason, note: reason === 'other' ? note : undefined });
    setBusy(false);
    if (!out.ok) setErr(out.message);
  };

  return (
    <div className={`hazard-item risk-${s.risk} suggestion`}>
      {s.photoUrl ? (
        <a className="hazard-photo big" href={s.photoUrl} target="_blank" rel="noreferrer">
          <img src={s.photoUrl} alt="" />
          {s.box && <div className="hazard-box" style={{ left: `${s.box.x * 100}%`, top: `${s.box.y * 100}%`, width: `${s.box.w * 100}%`, height: `${s.box.h * 100}%` }} />}
        </a>
      ) : <div className="hazard-photo big thumb">No photo</div>}
      <div className="suggestion-body">
        <div className="hazard-title"><span className={`pill risk ${s.risk}`}>{RISK[s.risk]}</span> {s.hazardLabel}</div>
        <p>{s.reason}</p>
        <p className="hint">
          {s.certainty === 'likely' ? 'Likely' : 'Possible'} · {s.place ?? 'Place unknown'} · photo {s.when}{s.by ? ` by ${s.by}` : ''} · {s.model}
          {s.linkedRecordId && <> · <a href={`/records/${s.linkedRecordId}`}>on a record</a></>}
        </p>

        {mode === 'idle' && (
          <div className="row-actions">
            <button type="button" className="primary" onClick={() => setMode('accept')}>Accept</button>
            <button type="button" className="secondary" onClick={() => setMode('dismiss')}>Dismiss</button>
          </div>
        )}

        {mode === 'accept' && (
          <div className="decide-form">
            <p className="hint">This creates a safety observation draft with this photo. It then follows the normal steps.</p>
            <label className="field">What is the hazard
              <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} />
            </label>
            <label className="field">Risk
              <select value={risk} onChange={(e) => setRisk(e.target.value as typeof risk)}>
                <option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
              </select>
            </label>
            {!s.hasPlace && (
              <label className="field">Where is this
                <select value={place} onChange={(e) => setPlace(e.target.value)}>
                  <option value="">Choose a place…</option>
                  {places.map((p) => <option key={p.id} value={p.id}>{p.path}</option>)}
                </select>
              </label>
            )}
            <div className="row-actions">
              <button type="button" className="primary" disabled={busy} onClick={accept}>{busy ? 'Saving…' : 'Accept and create draft'}</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setMode('idle')}>Cancel</button>
            </div>
          </div>
        )}

        {mode === 'dismiss' && (
          <div className="decide-form">
            <label className="field">Why
              <select value={reason} onChange={(e) => setReason(e.target.value as typeof reason)}>
                {REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            {reason === 'other' && <label className="field">Say why<input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>}
            <div className="row-actions">
              <button type="button" className="primary" disabled={busy} onClick={dismiss}>{busy ? 'Saving…' : 'Dismiss'}</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setMode('idle')}>Cancel</button>
            </div>
          </div>
        )}
        {err && <p className="hint bad-text">{err}</p>}
      </div>
    </div>
  );
}
