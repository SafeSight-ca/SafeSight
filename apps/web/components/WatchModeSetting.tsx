'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { setWatchAllowedAction } from '@/app/p/[projectId]/setup/actions';

/** Setup > AI models: an admin allows or stops Watch mode on the project. */
export function WatchModeSetting({ projectId, allowed, gatePassed, canEdit }: { projectId: string; allowed: boolean; gatePassed: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(allowed);
  const [asTest, setAsTest] = useState(false);
  const [error, setError] = useState('');
  const [busy, start] = useTransition();
  const blocked = !on && !gatePassed && !asTest;
  return (
    <div>
      <label className="switch">
        <input type="checkbox" role="switch" aria-label="Allow Watch mode on this project" checked={on} disabled={!canEdit || busy || blocked}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next); setError('');
            start(async () => {
              const r = await setWatchAllowedAction(projectId, next, asTest).catch(() => ({ ok: false as const, message: 'Not saved. Try again.' }));
              if (r.ok) { setAsTest(false); router.refresh(); } else { setOn(!next); setError(r.message); }
            });
          }} />
        {on ? 'Allowed' : 'Not allowed'}
      </label>
      {canEdit && !on && !gatePassed && (
        <label className="hint" style={{ display: 'block', marginTop: 6 }}>
          <input type="checkbox" checked={asTest} disabled={busy} onChange={(e) => setAsTest(e.target.checked)} />{' '}
          Allow it as a test. No AI model has passed the gate yet, so Safi may raise more false alarms.
        </label>
      )}
      {error && <div className="hint bad-text" role="alert">{error}</div>}
    </div>
  );
}
