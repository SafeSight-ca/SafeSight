import Link from 'next/link';
import { notFound } from 'next/navigation';
import { projectPage } from '@/lib/page-context';
import { hazardAccuracy, listSuggestions, WATCH_GATE, DISMISS_REASONS } from '@/lib/services/hazards';
import { listLocations, locationPaths } from '@/lib/services/places';
import { HAZARD_TYPES } from '@/lib/hazards/findings';
import { modelStatuses } from '@/lib/services/hazard-models';
import { Empty } from '@/components/Bits';
import { SuggestionCard } from '@/components/SuggestionCard';
import { ago } from '@/components/AlertList';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'AI suggestions' };

const VIEWS = { new: 'Waiting', decided: 'Decided', accuracy: 'Accuracy' } as const;
const typeLabel = (t: string) => (HAZARD_TYPES as Record<string, string>)[t] ?? t;
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '—');

/** Supervisors' list of AI hazard suggestions (shadow mode: workers never see these). */
export default async function AiSuggestions({ params, searchParams }: { params: Promise<{ projectId: string }>; searchParams: Promise<{ view?: string }> }) {
  const { projectId } = await params;
  const sp = await searchParams;
  const view = (sp.view && sp.view in VIEWS ? sp.view : 'new') as keyof typeof VIEWS;
  const { ctx, project } = await projectPage(projectId);
  if (project.role !== 'reviewer' && project.role !== 'admin') notFound();
  const on = (await modelStatuses(ctx, { projectId })).models.some((m) => m.enabled && m.ready);

  const head = (
    <div className="page-head">
      <div>
        <h1>AI suggestions</h1>
        <p className="sub">
          Possible hazards the AI saw in site photos. Only supervisors see them. Accept one to make it a safety observation, or dismiss it with a reason.
          {!on && <> <strong>Photo checks are off</strong> (<Link href={`/p/${projectId}/setup/models`}>choose AI models</Link>).</>}
        </p>
      </div>
      <div className="tabs">{(Object.keys(VIEWS) as Array<keyof typeof VIEWS>).map((k) => <Link key={k} href={`?view=${k}`} className={k === view ? 'on' : undefined}>{VIEWS[k]}</Link>)}</div>
    </div>
  );

  if (view === 'accuracy') {
    const acc = await hazardAccuracy(ctx, { projectId });
    const decidedAll = acc.models.reduce((a, m) => a + m.accepted + m.dismissed, 0);
    return (
      <>
        {head}
        <section className="section">
          <h3>Each model</h3>
          {acc.models.length ? (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Model</th><th>Level</th><th>Photos checked</th><th>Suggestions</th><th>Right</th><th>Missed</th><th>High-risk missed</th><th>Per photo</th></tr></thead>
              <tbody>{acc.models.map((m) => {
                const decided = m.accepted + m.dismissed;
                return (
                  <tr key={`${m.model}-${m.model_version}-${m.level}`}>
                    <td><strong>{m.model}</strong>{m.model_version !== '1' && <div className="hint">{m.model_version}</div>}</td>
                    <td>{m.level}</td>
                    <td>{m.photos}{m.failed ? <div className="hint bad-text">{m.failed} failed</div> : null}</td>
                    <td>{m.suggestions}{m.waiting ? <div className="hint">{m.waiting} waiting</div> : null}</td>
                    <td>{pct(m.accepted, decided)}<div className="hint">{m.accepted} of {decided} decided</div></td>
                    <td>{m.missed}</td>
                    <td className={m.high_missed ? 'bad-text' : undefined}>{m.high_missed}</td>
                    <td>{m.photos ? (m.suggestions / m.photos).toFixed(2) : '—'}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          ) : <Empty title="No checks yet">Numbers appear once photos have been checked.</Empty>}
          <p className="hint">
            <strong>Right</strong> = accepted ÷ (accepted + dismissed). <strong>Missed</strong> = safety observations the crew reported on a photo the model had checked, of a hazard type it did not suggest.
            Nothing found never means safe.
          </p>
        </section>
        <section className="section">
          <h3>Watch mode gate</h3>
          <p className="sub">Proposed values, to agree with the company: at least {WATCH_GATE.decided} suggestions decided, and at least {Math.round(WATCH_GATE.right * 100)}% right. Every high-risk miss reviewed.</p>
          {acc.models.map((m) => {
            const decided = m.accepted + m.dismissed, right = decided ? m.accepted / decided : 0;
            const ok = decided >= WATCH_GATE.decided && right >= WATCH_GATE.right;
            return <p key={`g-${m.model}-${m.model_version}-${m.level}`}><span className={`pill ${ok ? 'done' : 'active'}`}>{ok ? 'Passes' : 'Not yet'}</span> {m.model} ({m.level}): {decided} of {WATCH_GATE.decided} decided, {pct(m.accepted, decided)} right</p>;
          })}
          {!acc.models.length && <p className="hint">Not yet: {decidedAll} decided.</p>}
        </section>
        {acc.types.length > 0 && (
          <section className="section">
            <h3>By hazard type</h3>
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Hazard type</th><th>Suggested</th><th>Accepted</th><th>Dismissed</th><th>Right</th></tr></thead>
              <tbody>{acc.types.map((t) => <tr key={t.hazard_type}><td>{typeLabel(t.hazard_type)}</td><td>{t.suggested}</td><td>{t.accepted}</td><td>{t.dismissed}</td><td>{pct(t.accepted, t.accepted + t.dismissed)}</td></tr>)}</tbody>
            </table></div>
          </section>
        )}
        {acc.reasons.length > 0 && (
          <section className="section">
            <h3>Why suggestions were dismissed</h3>
            <ul>{acc.reasons.map((r) => <li key={r.reason}>{(DISMISS_REASONS as Record<string, string>)[r.reason] ?? r.reason}: {r.n}</li>)}</ul>
          </section>
        )}
      </>
    );
  }

  const [{ items, counts }, places] = await Promise.all([listSuggestions(ctx, { projectId, view }), listLocations(ctx, { projectId })]);
  const locIds = (places.locations as Array<{ id: string }>).map((l) => l.id);
  const paths = await locationPaths(ctx.db, locIds);
  const placeOptions = locIds.map((id) => ({ id, path: paths.get(id) ?? '' })).sort((a, b) => a.path.localeCompare(b.path));

  return (
    <>
      {head}
      {view === 'new' ? (
        <section className="section">
          <h3 className={counts.waiting ? 'attention' : undefined}>Waiting for a decision ({counts.waiting}{counts.high ? `, ${counts.high} high risk` : ''})</h3>
          {items.length ? (
            <div className="hazard-list">
              {items.map((s) => (
                <SuggestionCard key={s.id} projectId={projectId} places={placeOptions} s={{
                  id: s.id, hazardLabel: typeLabel(s.hazard_type), risk: s.risk_level, certainty: s.certainty, reason: s.reason, box: s.box,
                  photoUrl: s.photo_url, place: s.place, hasPlace: !!s.location_id, when: ago(s.captured_at), by: s.captured_by_name,
                  model: s.model, linkedRecordId: s.linked_record_id,
                }} />
              ))}
            </div>
          ) : <Empty title="Nothing waiting">{on ? 'New photos are checked as they come in.' : 'Turn photo checks on to see suggestions here.'}</Empty>}
        </section>
      ) : (
        <section className="section">
          <h3>Decided</h3>
          {items.length ? (
            <div className="list">
              {items.map((s) => (
                <div key={s.id} className="row-card decided">
                  <div>
                    <div className="row-title"><span className={`pill risk ${s.risk_level}`}>{s.risk_level}</span> {typeLabel(s.hazard_type)}: {s.reason}</div>
                    <div className="sub">
                      {s.status === 'accepted' ? <>Accepted{s.record_id && <> · <a href={`/records/${s.record_id}`}>open the record</a></>}</> : <>Dismissed: {(DISMISS_REASONS as Record<string, string>)[(s.dismiss_reason ?? '').split(':')[0]] ?? s.dismiss_reason}{s.dismiss_reason?.startsWith('other:') ? ` (${s.dismiss_reason.slice(6).trim()})` : ''}</>}
                      {' · '}{s.decided_by_name ?? 'Someone'}, {s.decided_at ? ago(s.decided_at) : ''} · {s.model}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : <Empty title="Nothing decided yet" />}
        </section>
      )}
    </>
  );
}
