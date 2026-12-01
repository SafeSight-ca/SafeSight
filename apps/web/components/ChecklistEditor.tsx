'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { checkChecklist } from '@safesight/tools/config-check';
import { saveChecklistAction } from '@/app/p/[projectId]/setup/actions';
import type { ChecklistDefinition, ChecklistStep } from '@/lib/services/checklists';

export interface RecordTypeInfo {
  type: string;
  title: string;
  choiceFields: Array<{ key: string; label: string; options: string[]; optionLabels: Record<string, string> }>;
}

const ANSWER_LABEL: Record<ChecklistStep['answer'], string> = {
  pass_fail: 'Pass or fail', pass_fail_na: 'Pass, fail or not applicable', reading: 'A number (reading)', photo: 'A photo',
};
const PHOTO_LABEL = { never: 'No photo', on_fail: 'Photo if it fails', always: 'Always a photo' } as const;

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 's_$1').slice(0, 40) || 'step';

function uniqueId(base: string, taken: string[]) {
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return id;
}

/**
 * Edit a checklist as a form: title, where it is done, and its steps. Problems are
 * shown as you type (the same rules the server checks). Saving makes a new version.
 */
export function ChecklistEditor({ projectId, initial, version, isNew, canEdit, recordTypes, assetTypes }: {
  projectId: string; initial: ChecklistDefinition; version: number | null; isNew: boolean; canEdit: boolean;
  recordTypes: RecordTypeInfo[]; assetTypes: string[];
}) {
  const router = useRouter();
  const [def, setDef] = useState<ChecklistDefinition>(initial);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; problems?: string[] } | null>(null);
  const [touched, setTouched] = useState(false);

  const workflows = useMemo(() => Object.fromEntries(recordTypes.map((r) => [r.type, {
    fields: Object.fromEntries(r.choiceFields.map((f) => [f.key, { type: 'choice', options: f.options }])),
  }])), [recordTypes]);
  const problems = useMemo(() => checkChecklist({ ...def, version: 1 }, workflows), [def, workflows]);

  const change = (d: ChecklistDefinition) => { setDef(d); setTouched(true); setResult(null); };
  const setStep = (i: number, s: Partial<ChecklistStep>) => change({ ...def, steps: def.steps.map((x, j) => (j === i ? clean({ ...x, ...s }) : x)) });
  const move = (i: number, by: number) => {
    const steps = [...def.steps];
    const [s] = steps.splice(i, 1);
    steps.splice(i + by, 0, s);
    change({ ...def, steps });
  };
  const addStep = () => change({ ...def, steps: [...def.steps, { id: uniqueId('new_step', def.steps.map((s) => s.id)), text: '', ask: '', answer: 'pass_fail', photo: 'on_fail' }] });

  async function save() {
    setBusy(true);
    setResult(null);
    const out = await saveChecklistAction(projectId, def, note);
    setBusy(false);
    if (out.ok) {
      setResult({ ok: true, text: `Saved as version ${out.version}. New checklists use it from now on.` });
      setTouched(false);
      setNote('');
      if (isNew) router.replace(`/p/${projectId}/setup/checklists/${out.name}`);
      else router.refresh();
    } else {
      setResult({ ok: false, text: 'Not saved.', problems: out.problems });
    }
  }

  function download() {
    const blob = new Blob([JSON.stringify({ $schema: './checklist.schema.json', ...def, version: version ?? 1 }, null, 2) + '\n'], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${def.checklist || 'checklist'}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const scope = def.scope ?? 'asset';
  const ro = !canEdit;

  return (
    <div className="editor">
      <section className="section">
        <div className="form-grid">
          <label className="field">Title
            <input value={def.title} disabled={ro} onChange={(e) => {
              const title = e.target.value;
              change({ ...def, title, ...(isNew ? { checklist: slug(title) } : {}) });
            }} placeholder="Fire door inspection" />
          </label>
          <label className="field">Short name (fixed once saved)
            <input value={def.checklist} disabled={ro || !isNew} onChange={(e) => change({ ...def, checklist: slug(e.target.value) })} />
          </label>
          <label className="field wide">What it is for
            <input value={def.description ?? ''} disabled={ro} onChange={(e) => change({ ...def, description: e.target.value || undefined })} />
          </label>
          <label className="field">Done on
            <select value={scope === 'location' ? '__room' : def.applies_to?.asset_type ?? ''} disabled={ro} onChange={(e) => {
              const v = e.target.value;
              const next = { ...def };
              if (v === '__room') { next.scope = 'location'; delete next.applies_to; }
              else { delete next.scope; next.applies_to = v ? { asset_type: v } : undefined; }
              change(next);
            }}>
              {assetTypes.map((t) => <option key={t} value={t}>One {t}</option>)}
              <option value="">Any door or equipment</option>
              <option value="__room">A room or area</option>
            </select>
          </label>
        </div>
      </section>

      <section className="section">
        <h2>Steps</h2>
        <p className="hint">The assistant asks the spoken question, one step at a time. A failed step can make a record by itself.</p>
        <ol className="edit-steps">
          {def.steps.map((s, i) => {
            const failType = recordTypes.find((r) => r.type === s.on_fail?.create);
            return (
              <li key={i}>
                <div className="edit-step-head">
                  <span className="n">{i + 1}</span>
                  <code className="hint">{s.id}</code>
                  {!ro && (
                    <span className="edit-step-tools">
                      <button type="button" className="secondary small" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
                      <button type="button" className="secondary small" disabled={i === def.steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
                      <button type="button" className="danger small" onClick={() => change({ ...def, steps: def.steps.filter((_, j) => j !== i) })}>Remove</button>
                    </span>
                  )}
                </div>
                <div className="form-grid">
                  <label className="field wide">Check, as written on the form
                    <input value={s.text} disabled={ro} onChange={(e) => {
                      const text = e.target.value;
                      // A new step takes its id from its text until it is saved.
                      const fresh = s.id.startsWith('new_step');
                      setStep(i, { text, ...(fresh && text ? { id: uniqueId(slug(text).slice(0, 24), def.steps.filter((_, j) => j !== i).map((x) => x.id)) } : {}) });
                    }} />
                  </label>
                  <label className="field wide">Spoken question
                    <input value={s.ask} disabled={ro} maxLength={140} onChange={(e) => setStep(i, { ask: e.target.value })} />
                  </label>
                  <label className="field">Answer
                    <select value={s.answer} disabled={ro} onChange={(e) => {
                      const answer = e.target.value as ChecklistStep['answer'];
                      setStep(i, { answer, ...(answer === 'photo' ? { photo: 'always', on_fail: undefined } : {}), ...(answer !== 'reading' ? { unit: undefined, min: undefined, max: undefined } : {}) });
                    }}>
                      {Object.entries(ANSWER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                  <label className="field">Photo
                    <select value={s.photo ?? 'never'} disabled={ro || s.answer === 'photo'} onChange={(e) => setStep(i, { photo: e.target.value as ChecklistStep['photo'] })}>
                      {Object.entries(PHOTO_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                  {s.answer === 'reading' && (
                    <>
                      <label className="field">Unit<input value={s.unit ?? ''} disabled={ro} placeholder="s, mm, kPa" onChange={(e) => setStep(i, { unit: e.target.value || undefined })} /></label>
                      <label className="field">Lowest that passes<input type="number" value={s.min ?? ''} disabled={ro} onChange={(e) => setStep(i, { min: num(e.target.value) })} /></label>
                      <label className="field">Highest that passes<input type="number" value={s.max ?? ''} disabled={ro} onChange={(e) => setStep(i, { max: num(e.target.value) })} /></label>
                    </>
                  )}
                  {s.answer !== 'photo' && (
                    <label className="field">If it fails, make
                      <select value={s.on_fail?.create ?? ''} disabled={ro} onChange={(e) => setStep(i, { on_fail: e.target.value ? { create: e.target.value } : undefined })}>
                        <option value="">Nothing</option>
                        {recordTypes.map((r) => <option key={r.type} value={r.type}>A {r.title.toLowerCase()}</option>)}
                      </select>
                    </label>
                  )}
                  {failType?.choiceFields.map((f) => (
                    <label className="field" key={f.key}>{f.label}
                      <select value={String(s.on_fail?.fields?.[f.key] ?? '')} disabled={ro} onChange={(e) => {
                        const fields = { ...(s.on_fail?.fields ?? {}) };
                        if (e.target.value) fields[f.key] = e.target.value; else delete fields[f.key];
                        setStep(i, { on_fail: { create: s.on_fail!.create, ...(Object.keys(fields).length ? { fields } : {}) } });
                      }}>
                        <option value="">Ask the worker</option>
                        {f.options.map((o) => <option key={o} value={o}>{f.optionLabels[o] ?? o}</option>)}
                      </select>
                    </label>
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
        {!ro && <button type="button" className="secondary" onClick={addStep}>Add a step</button>}
      </section>

      <section className="section save-bar">
        {touched && problems.length > 0 && (
          <div className="problems"><strong>Fix before saving:</strong><ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
        )}
        {result && (
          <div className={result.ok ? 'notice ok' : 'problems'}>
            <strong>{result.text}</strong>
            {result.problems && <ul>{result.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          </div>
        )}
        <div className="save-row">
          {!ro && <input className="grow" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed? (kept with the version)" />}
          <button type="button" className="secondary" onClick={download}>Download JSON</button>
          {!ro && <button type="button" className="primary" disabled={busy || !touched || problems.length > 0} onClick={save}>{busy ? 'Saving…' : isNew ? 'Save checklist' : 'Save as new version'}</button>}
        </div>
      </section>
    </div>
  );
}

const num = (v: string) => (v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));

/** Drops empty optional keys so the saved JSON stays tidy. */
function clean(s: ChecklistStep): ChecklistStep {
  const out = { ...s } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out as unknown as ChecklistStep;
}
