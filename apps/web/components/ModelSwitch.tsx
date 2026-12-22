'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { setModelEnabledAction } from '@/app/p/[projectId]/setup/actions';

export function ModelSwitch({ projectId, modelKey, label, enabled, canEdit }: { projectId: string; modelKey: string; label: string; enabled: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [error, setError] = useState('');
  const [busy, start] = useTransition();
  return (
    <>
      <label className="switch">
        <input type="checkbox" role="switch" aria-label={`${label}: check new photos`} checked={on} disabled={!canEdit || busy}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next); setError('');
            start(async () => {
              const r = await setModelEnabledAction(projectId, modelKey, next).catch(() => ({ ok: false as const, message: 'Not saved. Try again.' }));
              if (r.ok) router.refresh(); else { setOn(!next); setError(r.message); }
            });
          }} />
        {on ? 'On' : 'Off'}
      </label>
      {error && <div className="hint bad-text" role="alert">{error}</div>}
    </>
  );
}
