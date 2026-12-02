'use client';

import { useState } from 'react';
import { setAlertEmailsAction } from '@/app/alerts/actions';

/** Turn alert emails on or off. Alerts always show in the app. */
export function AlertEmailForm({ email, on }: { email: string | null; on: boolean }) {
  const [value, setValue] = useState(on);
  const [busy, setBusy] = useState(false);
  return (
    <section className="card section form-stack">
      <h2>Alerts</h2>
      <p className="sub">You get an alert for a new job, a repair to check, a photo request or an urgent hazard. They show under the bell at the top.</p>
      <label className="check">
        <input type="checkbox" checked={value && !!email} disabled={busy || !email} onChange={async (e) => {
          const next = e.target.checked;
          setValue(next); setBusy(true);
          const out = await setAlertEmailsAction(next);
          setBusy(false);
          if (!out.ok) setValue(!next);
        }} />
        {email ? <>Also email them to {email}</> : <>Email copies are off: your account has no email address</>}
      </label>
    </section>
  );
}
