'use client';

import { useState } from 'react';
import { changeOwnPasswordAction } from '@/app/p/[projectId]/setup/actions';

/** Change your own password (for example after getting a temporary one). */
export function PasswordForm() {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form className="card section form-stack" onSubmit={async (e) => {
      e.preventDefault();
      if (a !== b) { setMsg({ ok: false, text: 'The two passwords are not the same.' }); return; }
      setBusy(true);
      const out = await changeOwnPasswordAction(a);
      setBusy(false);
      setMsg(out.ok ? { ok: true, text: 'Password changed. Use it next time you sign in, on the phone too.' } : { ok: false, text: out.message });
      if (out.ok) { setA(''); setB(''); }
    }}>
      <h2>Change your password</h2>
      <label className="field">New password (10 characters or more)<input type="password" autoComplete="new-password" value={a} onChange={(e) => setA(e.target.value)} minLength={10} required /></label>
      <label className="field">Once more<input type="password" autoComplete="new-password" value={b} onChange={(e) => setB(e.target.value)} minLength={10} required /></label>
      {msg && <div className={msg.ok ? 'notice ok' : 'problems'}>{msg.text}</div>}
      <div><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button></div>
    </form>
  );
}
