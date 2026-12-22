'use client';

import { useState } from 'react';
import { checkRecordPhotos } from '@/app/records/[id]/hazard-actions';

export function HazardCheckButton({ recordId, label }: { recordId: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; message: string } | null>(null);
  return (
    <div className="hazard-run">
      <button type="button" className="secondary" disabled={busy} onClick={async () => {
        setBusy(true); setMsg(null);
        try { setMsg(await checkRecordPhotos(recordId)); } catch { setMsg({ ok: false, message: 'The check did not run. Try again.' }); }
        setBusy(false);
      }}>{busy ? 'Checking…' : label}</button>
      {msg && <span className={`hint ${msg.ok ? '' : 'bad-text'}`}>{msg.message}</span>}
    </div>
  );
}
