import { after } from 'next/server';
import type { Db, Queryable } from '../db';
import { one } from '../db';
import type { Ctx, RecordRow } from '../context';
import { notFound } from '../errors';
import { fieldOrder, fieldValueLabel, isReviewer, phaseOf, type Role, type Transition, type WorkflowDefinition } from '../workflow';
import { fmtDay } from '../labels';
import { APP_URL, mailerFromEnv } from '../mail';
import { locationPaths } from './places';

/**
 * Alerts tell a person that something needs them. The rules are general, so they
 * work for every workflow:
 *   new_job        a job was assigned to you (effect create_action)
 *   sent_back      your job was sent back or reopened (effect reopen_action)
 *   photo_request  someone asked you for a photo (effect create_evidence_request)
 *   to_check       a record now waits for a supervisor (the next step is supervisor-only)
 *   closed         a record you reported or worked on was closed (in the app only, no email)
 *   urgent         the record matches the workflow's "urgent_when" (for example a
 *                  high-risk hazard): every supervisor, at once, once per record
 * Nobody is alerted about their own action.
 */
export type AlertKind = 'new_job' | 'sent_back' | 'photo_request' | 'to_check' | 'closed' | 'urgent';
const EMAILED = new Set<AlertKind>(['new_job', 'sent_back', 'photo_request', 'to_check', 'urgent']);

type Def = WorkflowDefinition;

const short = (s: string | null | undefined, n = 60) => {
  const t = (s ?? '').trim().replace(/\s+/g, ' ');
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** "Closer missing" and "Level 2 / Room 214 · D-214A" for an alert. */
async function describe(tx: Queryable, rec: RecordRow) {
  const paths = await locationPaths(tx, [rec.location_id]);
  const asset = rec.asset_id ? await one<{ tag: string }>(tx, 'select tag from assets where id = $1', [rec.asset_id]) : undefined;
  const place = [paths.get(rec.location_id), asset?.tag].filter(Boolean).join(' · ');
  return { name: short(rec.title) || short(rec.description) || rec.definition.title, place };
}

const nameOf = async (tx: Queryable, userId: string) =>
  (await one<{ name: string }>(tx, 'select name from profiles where id = $1', [userId]))?.name ?? 'Someone';

const reviewersOf = async (tx: Queryable, projectId: string) =>
  (await tx.query<{ user_id: string }>(`select user_id from project_members where project_id = $1 and role in ('reviewer', 'admin')`, [projectId]))
    .map((r) => r.user_id);

async function add(tx: Queryable, rec: RecordRow, actorId: string, a: { to: (string | null | undefined)[]; kind: AlertKind; title: string; body: string }) {
  const to = [...new Set(a.to.filter((x): x is string => !!x && x !== actorId))];
  for (const userId of to) {
    await tx.query(
      `insert into alerts (user_id, project_id, record_id, kind, title, body, urgent, created_by, email_status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ${a.kind === 'urgent' ? `on conflict (record_id, user_id) where kind = 'urgent' do nothing` : ''}`,
      [userId, rec.project_id, rec.id, a.kind, a.title, a.body, a.kind === 'urgent', actorId, EMAILED.has(a.kind) ? 'pending' : null],
    );
  }
  return to.length;
}

/** The alerts one workflow step causes. Runs inside the step's transaction. */
export async function alertsForTransition(
  tx: Queryable, rec: RecordRow, t: Transition, actor: { userId: string; role: Role },
  input: { ownerId?: string; dueDate?: string; instruction?: string; reason?: string; assignedTo?: string },
) {
  const def = rec.definition;
  const { name, place } = await describe(tx, rec);
  const effects = t.effects ?? [];
  const say = (...parts: (string | undefined)[]) => parts.filter((p) => p && p.trim()).join(' ');

  if (effects.includes('create_action')) {
    await add(tx, rec, actor.userId, {
      to: [input.ownerId], kind: 'new_job', title: `New job: ${name}`,
      body: say(`${place}.`, input.dueDate ? `Due ${fmtDay(input.dueDate)}.` : undefined, input.instruction),
    });
  }
  if (effects.includes('reopen_action')) {
    const owner = await one<{ owner_id: string }>(tx, `select owner_id from actions where record_id = $1 and status <> 'cancelled' order by created_at desc limit 1`, [rec.id]);
    await add(tx, rec, actor.userId, {
      to: [owner?.owner_id], kind: 'sent_back', title: `Sent back: ${name}`, body: say(`${place}.`, input.reason ?? input.instruction),
    });
  }
  if (effects.includes('create_evidence_request')) {
    await add(tx, rec, actor.userId, {
      to: [input.assignedTo ?? rec.created_by], kind: 'photo_request', title: `Photo needed: ${name}`, body: say(`${place}.`, input.instruction),
    });
  }

  // The next step belongs to a supervisor: tell them, unless a supervisor just acted.
  const supervisorNext = def.transitions.some((x) => x.from.includes(t.to) && x.roles.every((r) => r === 'reviewer' || r === 'admin'));
  if (supervisorNext && !isReviewer(actor.role)) {
    await add(tx, rec, actor.userId, {
      to: await reviewersOf(tx, rec.project_id), kind: 'to_check', title: `To check: ${name}`,
      body: say(`${def.statuses[t.to]?.label ?? t.to}.`, `${await nameOf(tx, actor.userId)} · ${place}`),
    });
  }

  if (phaseOf(def, t.to) === 'done') {
    const owners = await tx.query<{ owner_id: string }>('select distinct owner_id from actions where record_id = $1', [rec.id]);
    await add(tx, rec, actor.userId, {
      to: [rec.created_by, ...owners.map((o) => o.owner_id)], kind: 'closed', title: `Closed: ${name}`, body: place,
    });
  }
}

/** Is this record urgent by its workflow's rule (for example risk level "high")? */
export function isUrgent(def: Def, fields: Record<string, unknown> | undefined): boolean {
  const u = def.urgent_when;
  return !!u && u.values.includes(String(fields?.[u.field] ?? ''));
}

/** An urgent record alerts every supervisor at once (once per record). Runs inside the change's transaction. */
export async function alertIfUrgent(tx: Queryable, rec: RecordRow, actorId: string) {
  const def = rec.definition as Def;
  if (!isUrgent(def, rec.fields)) return;
  const phase = phaseOf(def, rec.work_status);
  if (phase !== 'initial' && phase !== 'active') return;
  const { name, place } = await describe(tx, rec);
  const details = fieldOrder(def)
    .filter((f) => rec.fields?.[f] !== undefined && rec.fields?.[f] !== '')
    .map((f) => `${def.fields![f].label}: ${fieldValueLabel(def, f, rec.fields[f])}`);
  await add(tx, rec, actorId, {
    to: await reviewersOf(tx, rec.project_id), kind: 'urgent', title: `Urgent: ${name}`,
    body: [details.join(', '), place, `Reported by ${await nameOf(tx, rec.created_by ?? actorId)}`].filter(Boolean).join(' · '),
  });
}

// ---- Reading alerts -------------------------------------------------------------

export interface AlertRow {
  id: string; project_id: string; project_name: string; record_id: string | null; kind: AlertKind;
  title: string; body: string | null; urgent: boolean; created_at: string; read_at: string | null;
}

/** The person's latest alerts (all projects) and how many are unread. */
export async function listAlerts(ctx: Ctx, input: { limit?: number; unreadOnly?: boolean } = {}) {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 200);
  const alerts = await ctx.db.query<AlertRow>(
    `select a.id, a.project_id, p.name as project_name, a.record_id, a.kind, a.title, a.body, a.urgent, a.created_at, a.read_at
       from alerts a join projects p on p.id = a.project_id
      where a.user_id = $1 ${input.unreadOnly ? 'and a.read_at is null' : ''}
      order by a.read_at is null desc, a.urgent desc, a.created_at desc limit $2`,
    [ctx.userId, limit],
  );
  const [{ unread }] = await ctx.db.query<{ unread: number }>('select count(*)::int as unread from alerts where user_id = $1 and read_at is null', [ctx.userId]);
  return { alerts, unread };
}

/** Marks some (or all) of the person's alerts as read. */
export async function markAlertsRead(ctx: Ctx, input: { ids?: string[] } = {}) {
  const rows = await ctx.db.query(
    `update alerts set read_at = now() where user_id = $1 and read_at is null
       and ($2::text is null or id = any(string_to_array($2, ',')::uuid[])) returning id`,
    [ctx.userId, input.ids?.length ? input.ids.join(',') : null],
  );
  return { marked: rows.length };
}

/** Opening an alert marks it read and says where to go. */
export async function openAlert(ctx: Ctx, input: { alertId: string }) {
  const a = await one<{ record_id: string | null; project_id: string }>(ctx.db,
    'update alerts set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2 returning record_id, project_id', [input.alertId, ctx.userId]);
  if (!a) throw notFound('alert');
  return a;
}

export async function getAlertEmailSetting(ctx: Ctx) {
  const p = await one<{ email: string | null; email_alerts: boolean }>(ctx.db, 'select email, email_alerts from profiles where id = $1', [ctx.userId]);
  return { email: p?.email ?? null, emailAlerts: p?.email_alerts ?? true };
}

export async function setAlertEmails(ctx: Ctx, input: { on: boolean }) {
  await ctx.db.query('update profiles set email_alerts = $2 where id = $1', [ctx.userId, input.on]);
  return { emailAlerts: input.on };
}

// ---- Email ------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/**
 * Sends the waiting alert emails. Alerts older than a day are not emailed any more
 * (for example after the mail service was set up later): they stay in the app.
 */
export async function sendPendingAlertEmails(db: Db) {
  const mailer = mailerFromEnv();
  const counts = { sent: 0, failed: 0, skipped: 0 };
  if (!mailer) return counts;
  await db.transaction(async (tx) => {
    const rows = await tx.query<{ id: string; title: string; body: string | null; urgent: boolean; record_id: string | null; project_name: string; email: string | null; email_alerts: boolean; fresh: boolean }>(
      `select a.id, a.title, a.body, a.urgent, a.record_id, p.name as project_name, u.email, u.email_alerts,
              a.created_at > now() - interval '1 day' as fresh
         from alerts a join profiles u on u.id = a.user_id join projects p on p.id = a.project_id
        where a.email_status = 'pending' order by a.created_at limit 50 for update of a skip locked`,
    );
    for (const r of rows) {
      let status: 'sent' | 'failed' | 'skipped' = 'skipped';
      if (r.fresh && r.email && r.email_alerts) {
        const link = r.record_id ? `${APP_URL()}/records/${r.record_id}` : APP_URL();
        try {
          await mailer.send({
            to: r.email,
            subject: `${r.urgent ? '⚠ ' : ''}${r.title} · ${r.project_name}`,
            text: `${r.title}\n${r.body ?? ''}\n\nOpen it: ${link}\n\n— SafeSight. Turn these emails off under Your account.`,
            html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#111">
<p style="margin:0 0 4px;color:#666;font-size:13px">${esc(r.project_name)}</p>
<p style="margin:0 0 8px;font-size:17px"><strong>${esc(r.title)}</strong></p>
${r.body ? `<p style="margin:0 0 16px">${esc(r.body)}</p>` : ''}
<p><a href="${esc(link)}" style="background:#FFC20E;color:#111;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:bold">Open it</a></p>
<p style="color:#888;font-size:12px;margin-top:24px">SafeSight. You can turn these emails off under Your account.</p></div>`,
          });
          status = 'sent';
        } catch (e) {
          console.error('alert email failed', e);
          status = 'failed';
        }
      }
      counts[status]++;
      await tx.query(`update alerts set email_status = $2, emailed_at = case when $2 = 'sent' then now() end where id = $1`, [r.id, status]);
    }
  });
  return counts;
}

/** After a change is saved: send its emails without making the person wait. */
export function scheduleAlertEmails(db: Db) {
  if (!mailerFromEnv()) return;
  const run = () => sendPendingAlertEmails(db).then(() => undefined, (e) => console.error('alert emails', e));
  try { after(run); } catch { void run(); }
}
