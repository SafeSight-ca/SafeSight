/**
 * PDF reports: one record (what, where, photos, work, full history) and one
 * checklist run (every step and answer, photos, the records failed steps made).
 * The same permission checks as the dashboard pages: whoever can open the page
 * can download its report.
 */
import { withActor } from '../db';
import { actorOf, type Ctx } from '../context';
import { getRecord } from './records';
import { getRun } from './checklists';
import { historyDetail, historyLabel, fmtDay, ORIGIN_LABEL, PURPOSE_LABEL, SOURCE_LABEL } from '../labels';
import { Report, when, type Cell, type Photo } from '../reports/pdf';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ReportFile { filename: string; bytes: Uint8Array }

const RESULT_LABEL: Record<string, string> = { pass: 'Pass', fail: 'Fail', na: 'Not applicable', done: 'Done' };

async function namesOf(ctx: Ctx, ids: Array<string | null | undefined>): Promise<(id: string | null | undefined) => string> {
  const want = [...new Set(ids.filter(Boolean))] as string[];
  const rows = want.length
    ? await withActor(ctx.db, actorOf(ctx), (tx) => tx.query<{ id: string; name: string | null }>('select id, name from profiles where id = any($1::uuid[])', [want]))
    : [];
  const map = new Map(rows.map((r) => [r.id, r.name ?? 'Someone']));
  return (id) => (id ? map.get(id) ?? 'Someone' : 'System');
}

async function projectName(ctx: Ctx, projectId: string) {
  const [p] = await withActor(ctx.db, actorOf(ctx), (tx) => tx.query<{ name: string }>('select name from projects where id = $1', [projectId]));
  return p?.name ?? '';
}

async function photoBytes(ctx: Ctx, fileRef: string | null): Promise<Uint8Array | null> {
  if (!fileRef || !ctx.storage) return null;
  try { return new Uint8Array((await ctx.storage.download(fileRef)).data); } catch { return null; }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'report';

export async function recordReport(ctx: Ctx, input: { recordId: string; timeZone: string }): Promise<ReportFile> {
  const data = await getRecord(ctx, { recordId: input.recordId });
  const r = data.record as Row;
  const tz = input.timeZone;
  const evidence = data.evidence as Row[];
  const actions = data.actions as Row[];
  const history = data.history as Row[];
  const name = await namesOf(ctx, [r.created_by, ...evidence.map((e) => e.captured_by), ...actions.flatMap((a) => [a.owner_id, a.created_by]),
    ...history.flatMap((h) => [h.by_user, h.details?.owner_id, h.details?.assigned_to])]);
  const project = await projectName(ctx, r.project_id);
  const tag = data.asset?.tag as string | undefined;

  const rep = await Report.create(`${data.typeLabel} report`, `${project} · ${data.typeLabel} ${r.id} · made ${when(new Date(), tz)} (${tz})`);
  const heading = `${tag ? `${tag}: ` : ''}${r.description || r.title || 'No description'}`;
  rep.setTitle(heading);
  rep.title(heading, `${data.locationPath ?? ''} · ${data.typeLabel} · ${data.statusLabel}`);

  rep.section('Summary');
  rep.facts([
    ['Status', data.statusLabel],
    ['Type', data.typeLabel],
    ['Location', data.locationPath],
    ['Door / asset', tag ? `${tag} (${data.asset?.type})` : null],
    ['Captured', `${when(r.captured_at, tz)} by ${name(r.created_by)}`],
    ['Origin', ORIGIN_LABEL[r.origin] ?? r.origin],
    ['How the location was set', SOURCE_LABEL[r.location_source] ?? r.location_source],
    ...data.fieldList.map((f): [string, string] => [f.label, f.value || '-']),
    ['Still missing', data.missingFields.length ? data.missingFields.join(', ') : null],
  ]);

  const live = evidence.filter((e) => !e.unlinked_at);
  const photos = live.filter((e) => e.kind === 'photo');
  const notes = live.filter((e) => e.transcript);
  if (notes.length) {
    rep.section('What was said');
    for (const e of notes) rep.paragraph(`“${e.transcript}” (${name(e.captured_by)}, ${when(e.captured_at, tz)})`);
  }
  if (photos.length) {
    rep.section(`Photos (${photos.length})`, rep.photoRowHeight());
    const list: Photo[] = [];
    for (const e of photos) list.push({ bytes: await photoBytes(ctx, e.file_ref), caption: `${PURPOSE_LABEL[e.purpose] ?? e.purpose} · ${when(e.captured_at, tz)} · ${name(e.captured_by)}` });
    await rep.photos(list);
  }

  if (actions.length) {
    rep.section('Work');
    rep.table(['Assigned to', 'Instruction', 'Due', 'Status'], [0.22, 0.46, 0.14, 0.18], actions.map((a): Cell[] => [
      { text: name(a.owner_id) }, { text: a.instruction ?? '' }, { text: a.due_date ? fmtDay(a.due_date) : '' },
      { text: a.status === 'completed' ? `Done ${when(a.completed_at, tz, 'date')}` : a.status === 'open' ? 'Open' : 'Cancelled', tone: a.status === 'open' ? 'normal' : 'muted' },
    ]));
  }

  rep.section('History');
  rep.table(['When', 'What', 'Who', 'Detail'], [0.19, 0.3, 0.16, 0.35], history.map((h): Cell[] => [
    { text: when(h.at, tz) },
    { text: historyLabel(h.event), bold: h.event.startsWith('decision:') },
    { text: `${h.actor_type === 'system' && !h.by_user ? 'System' : name(h.by_user)}${h.actor_type === 'ai' ? ' (AI)' : ''}` },
    { text: historyDetail(h as { event: string; details?: unknown }, name, data.statusLabels), tone: 'muted' },
  ]));

  return { filename: `safesight-${slug(tag ?? data.typeLabel)}-${slug(r.description ?? '')}.pdf`.replace(/--+/g, '-'), bytes: await rep.bytes() };
}

export async function checklistReport(ctx: Ctx, input: { runId: string; timeZone: string }): Promise<ReportFile> {
  const run = await getRun(ctx, { runId: input.runId });
  const tz = input.timeZone;
  const project = await projectName(ctx, run.projectId);
  const where = run.assetTag ?? run.locationPath.split(' / ').at(-1) ?? '';

  // Photos and the records made from failed steps (getRun has names, not ids).
  const extra = await withActor(ctx.db, actorOf(ctx), async (tx) => ({
    evidence: await tx.query<{ step_id: string; file_ref: string | null; captured_at: string }>(
      `select distinct on (a.step_id) a.step_id, e.file_ref, e.captured_at from checklist_answers a join evidence e on e.id = a.evidence_id
        where a.run_id = $1 and e.kind = 'photo' order by a.step_id, a.answered_at desc`, [run.id]),
    records: await tx.query<{ id: string; description: string | null; status: string; step_id: string }>(
      `select r.id, r.description, coalesce(w.definition->'statuses'->r.work_status->>'label', r.work_status) as status, a.step_id
         from checklist_answers a join records r on r.id = a.record_id left join workflow_definitions w on w.id = r.workflow_definition_id
        where a.run_id = $1 order by a.answered_at`, [run.id]),
  }));
  const photoOf = new Map(extra.evidence.map((e) => [e.step_id, e]));

  const rep = await Report.create('Checklist report', `${project} · Checklist ${run.id} · made ${when(new Date(), tz)} (${tz})`);
  rep.setTitle(`${run.title} - ${where}`);
  rep.title(`${run.title}: ${where}`, run.locationPath);

  const passed = run.steps.filter((s) => s.result === 'pass' || s.result === 'done').length;
  const na = run.steps.filter((s) => s.result === 'na').length;
  rep.section('Summary');
  rep.facts([
    ['Status', run.status === 'completed' ? 'Complete' : `In progress: ${run.progress.done} of ${run.progress.total} steps`],
    ['Result', `${passed} passed, ${run.fails} failed${na ? `, ${na} not applicable` : ''}`],
    ['Started', `${when(run.startedAt, tz)}${run.startedBy ? ` by ${run.startedBy}` : ''}`],
    ['Completed', run.completedAt ? when(run.completedAt, tz) : null],
  ]);

  rep.section('Steps');
  rep.table(['#', 'Check', 'Result', 'Note', 'By'], [0.05, 0.4, 0.15, 0.22, 0.18], run.steps.map((s): Cell[] => {
    const reading = s.value != null ? `${s.value}${s.unit ? ` ${s.unit}` : ''}` : '';
    const limit = s.answer === 'reading' ? [s.min !== undefined ? `min ${s.min}` : '', s.max !== undefined ? `max ${s.max}` : ''].filter(Boolean).join(', ') : '';
    return [
      { text: String(s.n) },
      { text: s.text + (limit ? ` (${limit}${s.unit ? ` ${s.unit}` : ''})` : '') },
      { text: s.result ? `${RESULT_LABEL[s.result]}${reading ? `: ${reading}` : ''}` : 'Not answered', bold: s.result === 'fail', tone: s.result === 'fail' ? 'bad' : s.result ? 'normal' : 'muted' },
      { text: [s.note, s.corrected ? 'Corrected' : ''].filter(Boolean).join('. '), tone: 'muted' },
      { text: s.answeredBy ? `${s.answeredBy}, ${when(s.answeredAt, tz)}` : '', tone: 'muted' },
    ];
  }));

  if (extra.records.length) {
    rep.section('Records made from failed steps');
    const stepNo = new Map(run.steps.map((s) => [s.id, s.n]));
    rep.table(['Step', 'Record', 'Status'], [0.1, 0.65, 0.25], extra.records.map((r): Cell[] => [
      { text: String(stepNo.get(r.step_id) ?? '') }, { text: r.description ?? '' }, { text: r.status },
    ]));
  }

  const withPhotos = run.steps.filter((s) => photoOf.has(s.id));
  if (withPhotos.length) {
    rep.section('Photos', rep.photoRowHeight());
    const list: Photo[] = [];
    for (const s of withPhotos) {
      const e = photoOf.get(s.id)!;
      list.push({ bytes: await photoBytes(ctx, e.file_ref), caption: `Step ${s.n}: ${s.text} · ${when(e.captured_at, tz)}` });
    }
    await rep.photos(list);
  }

  return { filename: `safesight-${slug(run.title)}-${slug(where)}.pdf`, bytes: await rep.bytes() };
}
