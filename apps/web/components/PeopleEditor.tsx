'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { addPersonAction, changeRoleAction, removePersonAction, resetPasswordAction } from '@/app/p/[projectId]/setup/actions';

type Role = 'worker' | 'reviewer' | 'assignee' | 'admin';
const ROLES: Array<[Role, string, string]> = [
  ['worker', 'Worker', 'Captures issues and runs checklists'],
  ['reviewer', 'Supervisor', 'Reviews, assigns and closes; sets up the project'],
  ['assignee', 'Contractor', 'Sees and repairs only the work given to them'],
  ['admin', 'Admin', 'Everything a supervisor can, and manages admins'],
];

/** People on the project: add by email, change roles, reset a password, remove. */
export function PeopleEditor({ projectId, people, me, canManage, isAdmin }: {
  projectId: string; me: string; canManage: boolean; isAdmin: boolean;
  people: Array<{ id: string; name: string; email: string | null; role: Role }>;
}) {
  const router = useRouter();
  const [form, setForm] = useState({ name: '', email: '', role: 'worker' as Role });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [secret, setSecret] = useState<{ who: string; email: string; password: string } | null>(null);
  const roleOptions = ROLES.filter(([r]) => r !== 'admin' || isAdmin);

  const done = (out: { ok: boolean; message?: string }, ok?: string) => {
    setMsg(out.ok ? (ok ? { ok: true, text: ok } : null) : { ok: false, text: out.message ?? 'Not saved.' });
    if (out.ok) router.refresh();
  };

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSecret(null);
    const out = await addPersonAction(projectId, form);
    setBusy(false);
    if (out.ok) {
      if (out.tempPassword) setSecret({ who: form.name, email: form.email.trim().toLowerCase(), password: out.tempPassword });
      setForm({ name: '', email: '', role: 'worker' });
      done(out, out.tempPassword ? undefined : `${form.name} already had an account and is now in this project.`);
    } else done(out);
  }

  return (
    <div className="grid2">
      <section className="section">
        <table>
          <thead><tr><th>Name</th><th>Role</th>{canManage && <th />}</tr></thead>
          <tbody>
            {people.map((p) => {
              const locked = !canManage || (p.role === 'admin' && !isAdmin);
              return (
                <tr key={p.id}>
                  <td><strong>{p.name}</strong>{p.id === me && <span className="hint"> (you)</span>}<div className="hint">{p.email ?? 'no email on file'}</div></td>
                  <td>
                    {locked ? ROLES.find(([r]) => r === p.role)?.[1] : (
                      <select value={p.role} onChange={async (e) => done(await changeRoleAction(projectId, p.id, e.target.value as Role), 'Role changed.')}>
                        {(p.role === 'admin' ? ROLES : roleOptions).map(([r, label]) => <option key={r} value={r}>{label}</option>)}
                      </select>
                    )}
                  </td>
                  {canManage && (
                    <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                      {!locked && p.id !== me && (
                        <>
                          <button type="button" className="secondary small" onClick={async () => {
                            const out = await resetPasswordAction(projectId, p.id);
                            if (out.ok) setSecret({ who: p.name, email: p.email ?? '', password: out.tempPassword }); else done(out);
                          }}>New password</button>{' '}
                          <button type="button" className="danger small" onClick={async () => {
                            if (window.confirm(`Take ${p.name} off this project? Their records and history stay.`)) done(await removePersonAction(projectId, p.id), `${p.name} was taken off the project.`);
                          }}>Remove</button>
                        </>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {msg && <div className={msg.ok ? 'notice ok' : 'problems'} style={{ marginTop: 12 }}>{msg.text}</div>}
      </section>

      <div className="form-stack">
        {secret && (
          <section className="card section secret">
            <h2>Give this to {secret.who}</h2>
            <p className="hint">Shown only once. They sign in with it on the phone app and the dashboard, then change it under their name at the top.</p>
            <dl><dt>Email</dt><dd>{secret.email}</dd><dt>Temporary password</dt><dd><code>{secret.password}</code></dd></dl>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="secondary small" onClick={() => navigator.clipboard?.writeText(`SafeSight sign-in\nEmail: ${secret.email}\nPassword: ${secret.password}`)}>Copy</button>
              <button type="button" className="secondary small" onClick={() => setSecret(null)}>Done</button>
            </div>
          </section>
        )}
        {canManage && (
          <form className="card section form-stack" onSubmit={add}>
            <h2>Add a person</h2>
            <label className="field">Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={80} /></label>
            <label className="field">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></label>
            <label className="field">Role
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
                {roleOptions.map(([r, label, what]) => <option key={r} value={r}>{label}: {what}</option>)}
              </select>
            </label>
            <div><button className="primary" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button></div>
          </form>
        )}
      </div>
    </div>
  );
}
