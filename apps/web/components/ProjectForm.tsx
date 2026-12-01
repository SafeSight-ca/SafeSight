'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createProjectAction, updateProjectAction } from '@/app/p/[projectId]/setup/actions';

function zones(): string[] {
  try { return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { return ['UTC']; }
}

/** Project name, time zone and camera switch; or, with `copyFrom`, a new project. */
export function ProjectForm({ projectId, initial, canEdit, copyOptions }: {
  projectId?: string; canEdit: boolean;
  initial: { name: string; timeZone: string | null; cameraEnabled: boolean };
  copyOptions?: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const isNew = !projectId;
  const all = useMemo(zones, []);
  const [name, setName] = useState(initial.name);
  const [tz, setTz] = useState(initial.timeZone ?? (isNew ? Intl.DateTimeFormat().resolvedOptions().timeZone : ''));
  const [camera, setCamera] = useState(initial.cameraEnabled);
  const [copyFrom, setCopyFrom] = useState(copyOptions?.[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    if (isNew) {
      const out = await createProjectAction({ name, timeZone: tz || undefined, copyFrom: copyFrom || undefined });
      setBusy(false);
      if (out.ok) router.push(`/p/${out.projectId}/setup/places`);
      else setMsg({ ok: false, text: out.message });
      return;
    }
    const out = await updateProjectAction(projectId, { name, timeZone: tz || null, cameraEnabled: camera });
    setBusy(false);
    setMsg(out.ok ? { ok: true, text: 'Saved.' } : { ok: false, text: out.message });
    if (out.ok) router.refresh();
  }

  return (
    <form className="card section form-stack" onSubmit={submit}>
      <label className="field">Project name
        <input value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} required maxLength={120} placeholder="Bow River School" />
      </label>
      <label className="field">Time zone (for times in reports)
        <select value={tz} onChange={(e) => setTz(e.target.value)} disabled={!canEdit}>
          <option value="">Each reader's own</option>
          {all.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
        </select>
      </label>
      {isNew && copyOptions && copyOptions.length > 0 && (
        <label className="field">Start with the checklists and record types of
          <select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
            {copyOptions.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}
      {!isNew && (
        <label className="check">
          <input type="checkbox" checked={camera} onChange={(e) => setCamera(e.target.checked)} disabled={!canEdit} />
          <span>Glasses may take photos on this project</span>
        </label>
      )}
      {msg && <div className={msg.ok ? 'notice ok' : 'problems'}>{msg.text}</div>}
      {canEdit && <div><button className="primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : isNew ? 'Make the project' : 'Save'}</button></div>}
    </form>
  );
}
