import Link from 'next/link';
import { Fragment } from 'react';
import { notFound } from 'next/navigation';
import { requireSession } from '@/lib/session';
import { AppError } from '@/lib/errors';
import { getRecord } from '@/lib/services/records';
import { listMembers } from '@/lib/services/dashboard';
import { listLocations } from '@/lib/services/places';
import { getMe } from '@/lib/services/me';
import { historyLabel, ORIGIN_LABEL, PURPOSE_LABEL, SOURCE_LABEL } from '@/lib/labels';
import { Shell } from '@/components/Shell';
import { Empty, StatusPill } from '@/components/Bits';
import { Time } from '@/components/Time';
import { AcceptSuggestion, Decisions, EditDescription, RelinkAsset, RemoveEvidence } from '@/components/RecordForms';

export const dynamic = 'force-dynamic';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export default async function RecordPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireSession();
  let data: Awaited<ReturnType<typeof getRecord>>;
  try {
    data = await getRecord(ctx, { recordId: id });
  } catch (e) {
    if (e instanceof AppError && (e.code === 'NOT_FOUND' || e.code === 'NOT_ALLOWED')) notFound();
    throw e;
  }
  const r = data.record as Row;
  const projectId = r.project_id as string;
  const [me, { members }, places] = await Promise.all([getMe(ctx), listMembers(ctx, { projectId }), listLocations(ctx, { projectId })]);
  const project = me.projects.find((p) => p.id === projectId);
  const name = (uid: string | null | undefined) => (uid ? members.find((m) => m.id === uid)?.name ?? 'Someone' : 'System');
  const isReviewer = data.role === 'reviewer' || data.role === 'admin';
  const canEdit = isReviewer || (r.created_by === ctx.userId && data.phase === 'initial');
  const locName = new Map((places.locations as Row[]).map((l) => [l.id, l.name]));
  const assetOptions = (places.assets as Row[]).map((a) => ({ id: a.id, tag: a.tag, type: a.type, where: locName.get(a.location_id) ?? '' }));

  const evidence = data.evidence as Row[];
  const linked = evidence.filter((e) => !e.unlinked_at);
  const photos = linked.filter((e) => e.kind === 'photo');
  const original = photos.find((e) => e.purpose === 'original');
  const repair = [...photos].reverse().find((e) => e.purpose === 'repair');
  const voice = linked.filter((e) => e.transcript);
  const openAction = (data.actions as Row[]).find((a) => a.status === 'open') ?? (data.actions as Row[]).at(-1);
  const pendingRequest = (data.requests as Row[]).find((q) => q.status === 'pending');

  return (
    <Shell projectId={projectId} projectName={project?.name} userName={me.user.name} role={data.role}>
      <p className="back"><Link href={`/p/${projectId}/review`}>← Review queue</Link></p>
      <div className="page-head">
        <div>
          <h1>{data.asset?.tag && <span className="pill tag" style={{ marginRight: 10, fontSize: 16, verticalAlign: 'middle' }}>{data.asset.tag}</span>}{r.description || 'No description yet'}</h1>
          <p className="sub">{data.locationPath} · {data.typeLabel} · captured <Time value={r.captured_at} /> by {name(r.created_by)}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {r.origin === 'ai_suggested_pending' && <span className="pill ai">AI suggestion</span>}
          <StatusPill label={data.statusLabel} phase={data.phase} />
        </div>
      </div>

      <div className="grid2">
        <div>
          <section className="card section">
            <h2>Photos</h2>
            {original && repair ? (
              <div className="compare">
                <figure className="photo"><div className="label">Before</div><img src={original.url} alt="Original issue" /><figcaption style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span><Time value={original.captured_at} /> · {name(original.captured_by)}</span>{isReviewer && <RemoveEvidence recordId={r.id} evidenceId={original.id} />}</figcaption></figure>
                <figure className="photo"><div className="label after">After repair</div><img src={repair.url} alt="Repair" /><figcaption style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span><Time value={repair.captured_at} /> · {name(repair.captured_by)}</span>{isReviewer && <RemoveEvidence recordId={r.id} evidenceId={repair.id} />}</figcaption></figure>
              </div>
            ) : null}
            {original && repair && evidence.some((e) => e.kind === 'photo' && e !== original && e !== repair) && <h3>All photos</h3>}
            {photos.length === 0 && <Empty title="No photos on this record yet" />}
            <div className="photos">
              {evidence.filter((e) => e.kind === 'photo' && !(original && repair && (e === original || e === repair))).map((e) => (
                <figure key={`${e.id}-${e.purpose}`} className={`photo ${e.unlinked_at ? 'unlinked' : ''}`}>
                  {e.url ? <a href={e.url} target="_blank" rel="noreferrer"><img src={e.url} alt={PURPOSE_LABEL[e.purpose] ?? e.purpose} /></a> : <div className="thumb" style={{ width: '100%', height: 160 }}>Not available</div>}
                  <figcaption style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                    <span><strong>{PURPOSE_LABEL[e.purpose] ?? e.purpose}</strong> · <Time value={e.captured_at} /> · {name(e.captured_by)}{e.unlinked_at && ' · removed'}</span>
                    {isReviewer && !e.unlinked_at && <RemoveEvidence recordId={r.id} evidenceId={e.id} />}
                  </figcaption>
                </figure>
              ))}
            </div>
            {voice.length > 0 && (
              <>
                <h3 style={{ marginTop: 16 }}>What was said</h3>
                {voice.map((e) => <div key={e.id} className="voice">“{e.transcript}” <span className="hint">· {name(e.captured_by)}, <Time value={e.captured_at} mode="time" /></span></div>)}
              </>
            )}
          </section>

          <section className="card section">
            <h2>History</h2>
            <ul className="timeline">
              {(data.history as Row[]).map((h) => (
                <li key={h.id}>
                  <span className={`dot ${h.actor_type === 'ai' ? 'is-ai' : h.event.startsWith('decision:') ? 'is-decision' : h.event === 'status_changed' ? 'is-status' : ''}`} />
                  <div>
                    <div><strong>{historyLabel(h.event)}</strong> · {h.actor_type === 'system' && !h.by_user ? 'System' : name(h.by_user)}
                      {h.actor_type === 'ai' && <span className="pill ai" style={{ marginLeft: 6 }}>AI</span>}
                      {' '}<span className="when"><Time value={h.at} /></span></div>
                    <HistoryDetail h={h} name={name} labels={data.statusLabels} />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div>
          <section className="card section">
            <h2>Decision</h2>
            {pendingRequest && <p className="msg wait" style={{ marginTop: 0 }}>Waiting for a photo from {name(pendingRequest.assigned_to)}: “{pendingRequest.instruction}”</p>}
            {r.origin === 'ai_suggested_pending' && isReviewer && (
              <div style={{ marginBottom: 12 }}>
                <p className="hint">The AI suggested this issue. A person must accept it before it can be approved.</p>
                <AcceptSuggestion recordId={r.id} />
              </div>
            )}
            {data.missingFields.length > 0 && <p className="hint">Still missing: {data.missingFields.join(', ')}.</p>}
            <Decisions recordId={r.id} transitions={data.availableTransitions} members={members} defaultAssignee={r.created_by} />
          </section>

          <section className="card section">
            <h2>Details</h2>
            <dl className="facts">
              <dt>Status</dt><dd>{data.statusLabel}</dd>
              <dt>Location</dt><dd>{data.locationPath}{r.location_source && <div className="hint">{SOURCE_LABEL[r.location_source] ?? r.location_source}</div>}</dd>
              <dt>Type</dt><dd>{data.typeLabel}</dd>
              <dt>Asset</dt><dd>{data.asset ? `${data.asset.tag} · ${data.asset.type}` : '—'}</dd>
              {data.fieldList.map((f) => <Fragment key={f.key}><dt>{f.label}</dt><dd>{f.value || <span className="hint">Not given yet</span>}</dd></Fragment>)}
              <dt>Origin</dt><dd>{ORIGIN_LABEL[r.origin] ?? r.origin}</dd>
              <dt>Captured</dt><dd><Time value={r.captured_at} /></dd>
              <dt>Received</dt><dd><Time value={r.received_at} /></dd>
              {openAction && <>
                <dt>Assigned to</dt><dd>{name(openAction.owner_id)} · due <Time value={openAction.due_date} mode="day" /> · {openAction.status}</dd>
                {openAction.instruction && <><dt>Instruction</dt><dd>{openAction.instruction}</dd></>}
              </>}
            </dl>
          </section>

          {canEdit && (
            <section className="card section">
              <h2>Correct the record</h2>
              <div className="stack" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <EditDescription recordId={r.id} description={r.description} />
                {isReviewer && <RelinkAsset recordId={r.id} assetId={r.asset_id} assets={assetOptions} />}
              </div>
              <p className="hint" style={{ marginBottom: 0 }}>Every change is kept in History.</p>
            </section>
          )}
        </div>
      </div>
    </Shell>
  );
}

function HistoryDetail({ h, name, labels }: { h: Row; name: (id: string | null) => string; labels: Record<string, string> }) {
  const d = (h.details ?? {}) as Row;
  const parts: string[] = [];
  if (h.event === 'status_changed') parts.push(`${labels[d.from] ?? d.from} → ${labels[d.to] ?? d.to}`);
  if (h.event === 'fields_edited' && d.before?.description !== d.after?.description) parts.push(`Description: “${d.before?.description ?? ''}” → “${d.after?.description ?? ''}”`);
  if (h.event === 'action_assigned') parts.push(`To ${name(d.owner_id)}${d.due_date ? `, due ${fmtDay(d.due_date)}` : ''}`);
  if (h.event === 'evidence_requested') parts.push(`From ${name(d.assigned_to)}: “${d.instruction}”`);
  if (h.event === 'evidence_linked' && d.purpose) parts.push(PURPOSE_LABEL[d.purpose] ?? d.purpose);
  if (h.event === 'origin_changed') parts.push(`${ORIGIN_LABEL[d.from] ?? d.from} → ${ORIGIN_LABEL[d.to] ?? d.to}`);
  if (h.event.startsWith('decision:')) {
    if (d.reason) parts.push(`Reason: ${d.reason}`);
    if (d.instruction) parts.push(`Instruction: ${d.instruction}`);
  }
  if (h.event === 'submitted_for_review') parts.push(d.review === 'queue' ? 'Placed in the review queue' : '');
  const text = parts.filter(Boolean).join(' · ');
  return text ? <div className="detail">{text}</div> : null;
}


const fmtDay = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
