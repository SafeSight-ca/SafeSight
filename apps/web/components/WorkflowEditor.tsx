'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { checkWorkflow } from '@safesight/tools/config-check';
import { saveWorkflowAction } from '@/app/p/[projectId]/setup/actions';
import { eventButton } from '@/lib/labels';
import type { WorkflowDefinition } from '@/lib/workflow';

const ROLE: Record<string, string> = { worker: 'workers', reviewer: 'reviewers', assignee: 'assignees', admin: 'admins' };
const PARTY: Record<string, string> = { action_owner: 'the person assigned the work', evidence_request_assignee: 'the person asked for the photo', record_creator: 'the person who captured it' };
const NEED: Record<string, string> = {
  reason: 'a reason', instruction: 'an instruction', owner_id: 'who does it', due_date: 'a due date', evidence: 'a photo',
  'evidence:repair': 'a repair photo', 'evidence:original': 'an original photo', 'evidence:requested_view': 'the requested photo', 'evidence:supporting': 'a photo',
};

/**
 * Edit a record type's workflow as JSON, with a plain-language view of what it
 * allows next to it. "The assistant may do this" switches change agent_allowed.
 * The same rules as `npm run check` are applied as you type; saving makes a new version.
 */
export function WorkflowEditor({ projectId, initial, version, canEdit, recordsUsingIt }: {
  projectId: string; initial: WorkflowDefinition; version: number; canEdit: boolean; recordsUsingIt: number;
}) {
  const router = useRouter();
  const start = useMemo(() => JSON.stringify(ordered(initial), null, 2), [initial]);
  const [text, setText] = useState(start);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; problems?: string[] } | null>(null);

  const parsed = useMemo((): { def?: WorkflowDefinition; error?: string } => {
    try { return { def: JSON.parse(text) }; } catch (e) { return { error: (e as Error).message }; }
  }, [text]);
  const problems = useMemo(() => (parsed.def ? checkWorkflow({ ...parsed.def, version: 1 }) : [`Not valid JSON: ${parsed.error}`]), [parsed]);
  const changed = text !== start;
  const def = parsed.def;

  const edit = (fn: (d: WorkflowDefinition) => void) => {
    if (!def) return;
    const d = structuredClone(def);
    fn(d);
    setText(JSON.stringify(d, null, 2));
    setResult(null);
  };

  async function save() {
    setBusy(true);
    setResult(null);
    const out = await saveWorkflowAction(projectId, text, note);
    setBusy(false);
    if (out.ok) { setResult({ ok: true, text: `Saved as version ${out.version}. New records use it from now on.` }); setNote(''); router.refresh(); }
    else setResult({ ok: false, text: 'Not saved.', problems: out.problems });
  }

  function download() {
    const blob = new Blob([JSON.stringify({ $schema: './workflow.schema.json', ...(def ?? initial), version }, null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(def ?? initial).workflow}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const label = (s: string) => def?.statuses?.[s]?.label ?? s;

  return (
    <div className="editor">
      {def?.statuses && Array.isArray(def.transitions) && (
        <section className="section">
          <h2>What can happen</h2>
          <p className="hint">Each line is a step a person can take. The switch says whether the assistant may take it for the person, by voice.</p>
          <table>
            <thead><tr><th>Step</th><th>From → to</th><th>Who</th><th>Needs</th><th>Assistant</th></tr></thead>
            <tbody>
              {def.transitions.map((t, i) => {
                const reviewerOnly = (t.roles ?? []).every((r) => r === 'reviewer' || r === 'admin');
                return (
                  <tr key={`${t.event}-${i}`}>
                    <td><strong>{eventButton(t.event)}</strong></td>
                    <td>{(t.from ?? []).map(label).join(', ')} → {label(t.to)}</td>
                    <td>{(t.roles ?? []).map((r) => ROLE[r] ?? r).join(', ')}{t.party ? <div className="hint">only {PARTY[t.party] ?? t.party}</div> : null}</td>
                    <td>{(t.requires ?? []).map((r) => NEED[r] ?? r).join(', ') || '-'}</td>
                    <td>
                      <label className="switch" title={reviewerOnly ? 'Decisions for reviewers are never made by the assistant' : undefined}>
                        <input type="checkbox" checked={!!t.agent_allowed} disabled={!canEdit || reviewerOnly}
                          onChange={(e) => edit((d) => { d.transitions[i].agent_allowed = e.target.checked; })} />
                        <span>{t.agent_allowed ? 'May do it' : 'No'}</span>
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="status-row">
            {Object.entries(def.statuses).map(([k, s]) => <span key={k} className={`pill ${s.phase === 'initial' ? 'initial' : s.phase === 'done' ? 'done' : s.phase === 'terminal' ? 'terminal' : 'active'}`}>{s.label}</span>)}
          </div>
        </section>
      )}

      <section className="section">
        <h2>Definition (JSON)</h2>
        <p className="hint">Everything else: statuses, fields, questions the assistant asks, who may do what. {recordsUsingIt ? `${recordsUsingIt} record${recordsUsingIt === 1 ? ' is' : 's are'} of this type; each keeps the version it started with.` : ''}</p>
        <textarea className="code" value={text} readOnly={!canEdit} spellCheck={false} rows={28} onChange={(e) => { setText(e.target.value); setResult(null); }} />
      </section>

      <section className="section save-bar">
        {changed && problems.length > 0 && (
          <div className="problems"><strong>Fix before saving:</strong><ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
        )}
        {result && (
          <div className={result.ok ? 'notice ok' : 'problems'}>
            <strong>{result.text}</strong>
            {result.problems && <ul>{result.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          </div>
        )}
        <div className="save-row">
          {canEdit && <input className="grow" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed? (kept with the version)" />}
          <button type="button" className="secondary" onClick={download}>Download JSON</button>
          {canEdit && changed && <button type="button" className="secondary" onClick={() => { setText(start); setResult(null); }}>Undo changes</button>}
          {canEdit && <button type="button" className="primary" disabled={busy || !changed || problems.length > 0} onClick={save}>{busy ? 'Saving…' : 'Save as new version'}</button>}
        </div>
      </section>
    </div>
  );
}

/** The database does not keep key order; show the name and title first, as in the config files. */
function ordered(d: WorkflowDefinition): WorkflowDefinition {
  const first = ['workflow', 'version', 'title', 'description', 'capture_first', 'urgent_when', 'required_fields', 'fields', 'missing_field_prompts', 'statuses', 'transitions'];
  const out: Record<string, unknown> = {};
  for (const k of first) if (k in d) out[k] = (d as unknown as Record<string, unknown>)[k];
  for (const [k, v] of Object.entries(d)) if (!(k in out)) out[k] = v;
  return out as unknown as WorkflowDefinition;
}
