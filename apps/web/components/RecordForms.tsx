'use client';

import { useActionState, useState } from 'react';
import { acceptSuggestion, decide, editRecord, relink, removeEvidence, type FormState } from '@/app/actions';
import { eventButton, REQUIRE_LABEL } from '@/lib/labels';
import { track } from '@/lib/analytics';

const idle: FormState = { ok: true, message: '' };
const Msg = ({ s }: { s: FormState }) => (s.message ? <div className={`msg ${s.ok ? 'ok' : 'err'}`}>{s.message}</div> : null);

export interface TransitionInfo { event: string; toLabel: string; requires: string[]; party?: string | null }
export interface Member { id: string; name: string; role: string }

/** The decisions this person may take now. Each form asks only for what the workflow requires. */
export function Decisions({ recordId, transitions, members, defaultAssignee }: {
  recordId: string; transitions: TransitionInfo[]; members: Member[]; defaultAssignee?: string | null;
}) {
  // Kept here because the form that was used disappears once the status moves on.
  const [notice, setNotice] = useState('');
  const sorted = [...transitions].sort((a, b) => rank(a.event) - rank(b.event));
  return (
    <div className="decisions">
      {notice && <div className="msg ok" role="status">{notice}</div>}
      {!transitions.length && <p className="hint">No decision is waiting for you on this record.</p>}
      {sorted.map((t, i) => <DecisionForm key={t.event} recordId={recordId} t={t} members={members} open={i === 0} defaultAssignee={defaultAssignee} onDone={setNotice} />)}
    </div>
  );
}

// The usual next step first, the ones that send work back or end it last.
const ORDER = ['approve', 'accept_repair', 'submit_repair', 'evidence_added', 'request_evidence', 'reopen', 'request_rework', 'dismiss'];
const rank = (e: string) => (ORDER.indexOf(e) + 1 || ORDER.length) ;

function DecisionForm({ recordId, t, members, open, defaultAssignee, onDone }: {
  recordId: string; t: TransitionInfo; members: Member[]; open: boolean; defaultAssignee?: string | null; onDone: (m: string) => void;
}) {
  // The parent shows the result: this form is gone once the status moves on.
  const [state, action, pending] = useActionState(async (prev: FormState, form: FormData) => {
    const r = await decide(prev, form);
    if (r.ok) track('record_decision_completed', { action: t.event });
    else track('$exception', { error_code: 'decision_failed' });
    if (r.ok) onDone(`${eventButton(t.event)}: done. The record is now “${t.toLabel}”.`);
    return r;
  }, idle);
  const fieldReqs = t.requires.filter((r) => !r.startsWith('evidence'));
  const evidenceReqs = t.requires.filter((r) => r.startsWith('evidence'));
  // A new photo must come with this event, from the field (the dashboard has no camera upload yet):
  // either any new evidence, or the field party's own photo (for example the repair photo).
  const needsUploadHere = t.requires.includes('evidence') || (evidenceReqs.length > 0 && !!t.party);
  const danger = t.event === 'dismiss' || t.event === 'request_rework';
  return (
    <details className="decision" open={open}>
      <summary><span>{eventButton(t.event)}</span><span className="hint">→ {t.toLabel}</span></summary>
      <form action={action} className="stack">
        <input type="hidden" name="recordId" value={recordId} />
        <input type="hidden" name="event" value={t.event} />
        {fieldReqs.map((r) => <RequiredField key={r} name={r} members={members} />)}
        {t.event === 'approve' && !fieldReqs.includes('instruction') && (
          <label className="field">What should they do? (optional)<input name="instruction" placeholder="Install the specified closer" /></label>
        )}
        {t.event === 'request_evidence' && defaultAssignee && <input type="hidden" name="assignedTo" value={defaultAssignee} />}
        {evidenceReqs.length > 0 && !needsUploadHere && (
          <p className="hint">Needs {evidenceReqs.map((r) => r.split(':')[1] ?? 'a').join(' and ')} photo{evidenceReqs.length > 1 ? 's' : ''} on the record (checked when you save).</p>
        )}
        {needsUploadHere ? (
          <p className="hint">This step is done from the glasses or phone, with the new photo.</p>
        ) : (
          <button type="submit" className={danger ? 'danger' : 'primary'} disabled={pending}>{pending ? 'Saving…' : eventButton(t.event)}</button>
        )}
        {!state.ok && <Msg s={state} />}
      </form>
    </details>
  );
}

function RequiredField({ name, members }: { name: string; members: Member[] }) {
  const label = REQUIRE_LABEL[name] ?? name;
  if (name === 'owner_id') {
    return (
      <label className="field">{label}
        <select name="owner_id" required defaultValue="">
          <option value="" disabled>Choose a person</option>
          {members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.role})</option>)}
        </select>
      </label>
    );
  }
  if (name === 'due_date') {
    const d = new Date(Date.now() + 7 * 86400000); // a week from today, in the viewer's own calendar
    const soon = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return <label className="field">{label}<input type="date" name="due_date" required defaultValue={soon} /></label>;
  }
  return <label className="field">{label}<textarea name={name} required placeholder={name === 'instruction' ? 'Close-up of the door head' : ''} /></label>;
}

export function EditDescription({ recordId, description }: { recordId: string; description: string | null }) {
  const [state, action, pending] = useActionState(editRecord, idle);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="recordId" value={recordId} />
      <label className="field">Description<textarea name="description" defaultValue={description ?? ''} /></label>
      <button type="submit" className="secondary" disabled={pending}>Save description</button>
      <Msg s={state} />
    </form>
  );
}

export function RelinkAsset({ recordId, assetId, assets }: { recordId: string; assetId: string | null; assets: { id: string; tag: string; type: string; where: string }[] }) {
  const [state, action, pending] = useActionState(relink, idle);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="recordId" value={recordId} />
      <label className="field">Asset
        <select name="assetId" defaultValue={assetId ?? 'none'}>
          <option value="none">No asset</option>
          {assets.map((a) => <option key={a.id} value={a.id}>{a.tag} · {a.type} · {a.where}</option>)}
        </select>
      </label>
      <button type="submit" className="secondary" disabled={pending}>Move to this asset</button>
      <Msg s={state} />
    </form>
  );
}

export function AcceptSuggestion({ recordId }: { recordId: string }) {
  const [state, action, pending] = useActionState(acceptSuggestion, idle);
  return (
    <form action={action} className="stack">
      <input type="hidden" name="recordId" value={recordId} />
      <button type="submit" className="primary" disabled={pending}>Accept the AI suggestion</button>
      <Msg s={state} />
    </form>
  );
}

export function RemoveEvidence({ recordId, evidenceId }: { recordId: string; evidenceId: string }) {
  const [state, action, pending] = useActionState(removeEvidence, idle);
  return (
    <form action={action}>
      <input type="hidden" name="recordId" value={recordId} />
      <input type="hidden" name="evidenceId" value={evidenceId} />
      <button type="submit" className="danger" style={{ padding: '2px 8px', fontSize: 12 }} disabled={pending}>Remove</button>
      {state.message && !state.ok && <span className="hint"> {state.message}</span>}
    </form>
  );
}
