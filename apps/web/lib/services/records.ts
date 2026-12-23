import type { Queryable } from '../db';
import { one, withActor } from '../db';
import { actorOf, assertCanView, loadRecord, partiesOf, roleIn, type Ctx, type RecordRow } from '../context';
import { AppError, invalid, notAllowed, notFound } from '../errors';
import {
  availableEvents, checkTransition, initialStatus, isReviewer, missingFields, phaseOf, validateFields, fieldValueLabel, fieldOrder,
  type Transition, type WorkflowDefinition,
} from '../workflow';
import { assertLocationInProject, assetInProject, locationPaths } from './places';
import type { LinkPurpose } from './evidence';
import { alertIfUrgent, alertsForTransition, scheduleAlertEmails } from './alerts';

export type Origin = 'crew_identified' | 'ai_suggested_crew_accepted' | 'ai_suggested_reviewer_accepted' | 'ai_suggested_pending';
export type LocationSource = 'voice_confirmed' | 'qr_scanned' | 'camera_suggested_confirmed' | 'reviewer_corrected';

const strip = ({ definition, ...r }: RecordRow) => r;

async function linkedKinds(tx: Queryable, recordId: string): Promise<string[]> {
  const rows = await tx.query<{ kind: string }>(
    `select e.kind::text from record_evidence re join evidence e on e.id = re.evidence_id
      where re.record_id = $1 and re.unlinked_at is null`,
    [recordId],
  );
  return rows.map((r) => r.kind);
}

/** Open records on the same asset (agent rule 4: offer to add evidence instead of a duplicate). */
async function openOnAsset(tx: Queryable, projectId: string, assetId: string, exceptId?: string) {
  return tx.query(
    `select r.id, r.type, r.work_status, r.description, r.captured_at
       from records r join workflow_definitions w on w.id = r.workflow_definition_id
      where r.project_id = $1 and r.asset_id = $2 and r.id <> coalesce($3::uuid, '00000000-0000-0000-0000-000000000000')
        and w.definition->'statuses'->r.work_status->>'phase' in ('initial', 'active')
      order by r.captured_at`,
    [projectId, assetId, exceptId ?? null],
  );
}

export interface CreateDraftInput {
  clientId: string;
  projectId: string;
  type: string;
  locationId: string;
  assetId?: string;
  title?: string;
  description?: string;
  fields?: Record<string, unknown>;
  evidenceIds?: string[];
  origin: Origin;
  locationSource: LocationSource;
  capturedAt?: string;
  /**
   * Server code only (never from a request or the model): the worker said yes, in a
   * later reply, to a hazard Safi read out. Lets Safi record "AI suggestion, accepted
   * by a person" on their behalf; History still shows it was done via Safi.
   */
  personConfirmed?: boolean;
}

/**
 * Creates a DRAFT. Missing required fields do not block saving (capture first);
 * they are returned so the caller can ask one question.
 */
export async function createDraft(ctx: Ctx, input: CreateDraftInput) {
  const result = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    await roleIn(tx, input.projectId, ctx.userId);
    if (ctx.actorType === 'ai' && (input.origin === 'ai_suggested_reviewer_accepted' || (input.origin === 'ai_suggested_crew_accepted' && !input.personConfirmed))) {
      throw notAllowed('only a person can accept an AI suggestion');
    }

    const existing = await one<{ id: string; project_id: string; created_by: string }>(tx, 'select id, project_id, created_by from records where client_id = $1', [input.clientId]);
    if (existing) {
      if (existing.project_id !== input.projectId || existing.created_by !== ctx.userId) throw new AppError('CONFLICT', 'this clientId is already used');
      const rec = await loadRecord(tx, existing.id);
      return { record: strip(rec), created: false, missingFields: missingFields(rec.definition, rec, await linkedKinds(tx, rec.id)), existingOpen: [] };
    }

    const wf = await one<{ id: string; definition: WorkflowDefinition }>(
      tx,
      'select id, definition from workflow_definitions where project_id = $1 and workflow_type = $2 order by version desc limit 1',
      [input.projectId, input.type],
    );
    if (!wf) throw notFound(`workflow "${input.type}"`);
    const fields = validateFields(wf.definition, input.fields);

    await assertLocationInProject(tx, input.projectId, input.locationId);
    if (input.assetId) {
      const asset = await assetInProject(tx, input.projectId, input.assetId);
      if (asset.location_id !== input.locationId) {
        // Agent rule 1: a door from another room needs the worker to choose.
        throw new AppError('CONFLICT', `asset ${asset.tag} is not in the active location`, { assetLocationId: asset.location_id });
      }
    }

    const [row] = await tx.query<{ id: string }>(
      `insert into records (client_id, project_id, type, workflow_definition_id, location_id, asset_id, work_status,
                            origin, location_source, title, description, fields, created_by, captured_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::text::jsonb, $13,
               -- when it was seen: given, else when its first photo or note was taken (offline: before it arrived)
               coalesce($14::timestamptz, (select min(captured_at) from evidence where id = any(string_to_array($15, ',')::uuid[])), now()))
       returning id`,
      [input.clientId, input.projectId, input.type, wf.id, input.locationId, input.assetId ?? null, initialStatus(wf.definition),
       input.origin, input.locationSource, input.title ?? null, input.description ?? null, JSON.stringify(fields),
       ctx.userId, input.capturedAt ?? null, (input.evidenceIds ?? []).join(',') || null],
    );

    for (const evidenceId of input.evidenceIds ?? []) {
      const ev = await one(tx, 'select id, project_id from evidence where id = $1', [evidenceId]);
      if (!ev || ev.project_id !== input.projectId) throw notFound('evidence');
      await tx.query(`insert into record_evidence (record_id, evidence_id, purpose, linked_by) values ($1, $2, 'original', $3)`, [row.id, evidenceId, ctx.userId]);
    }

    const rec = await loadRecord(tx, row.id);
    await alertIfUrgent(tx, rec, ctx.userId);
    return {
      record: strip(rec),
      created: true,
      missingFields: missingFields(rec.definition, rec, await linkedKinds(tx, rec.id)),
      existingOpen: input.assetId ? await openOnAsset(tx, input.projectId, input.assetId, rec.id) : [],
    };
  });
  scheduleAlertEmails(ctx.db);
  return result;
}

/**
 * Edits title, description or fields. The creator may edit while the record is
 * still a draft (or waiting for evidence); reviewers may edit any open record.
 * Accepting an AI suggestion (origin -> ai_suggested_crew_accepted) needs a person.
 */
export async function updateRecord(
  ctx: Ctx,
  input: { recordId: string; title?: string | null; description?: string | null; fields?: Record<string, unknown>; acceptAiSuggestion?: boolean },
) {
  const result = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId, true);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    const phase = phaseOf(rec.definition, rec.work_status);
    if (phase === 'done' || phase === 'terminal') throw new AppError('CONFLICT', `record is ${rec.work_status}`);
    const creatorMayEdit = rec.created_by === ctx.userId && (phase === 'initial' || rec.work_status === 'needs_evidence');
    if (!isReviewer(role) && !creatorMayEdit) throw notAllowed('you cannot edit this record now');

    let origin = rec.origin;
    if (input.acceptAiSuggestion) {
      if (ctx.actorType === 'ai') throw notAllowed('only a person can accept an AI suggestion');
      if (rec.origin !== 'ai_suggested_pending') throw invalid('this record is not an AI suggestion');
      origin = 'ai_suggested_crew_accepted';
    }
    const [updated] = await tx.query(
      `update records set title = $2, description = $3, fields = $4::text::jsonb, origin = $5 where id = $1 returning *`,
      [rec.id,
       input.title !== undefined ? input.title : rec.title,
       input.description !== undefined ? input.description : rec.description,
       JSON.stringify({ ...rec.fields, ...validateFields(rec.definition, input.fields) }),
       origin],
    );
    await alertIfUrgent(tx, { ...(updated as RecordRow), definition: rec.definition }, ctx.userId);
    return { record: updated, missingFields: missingFields(rec.definition, updated, await linkedKinds(tx, rec.id)) };
  });
  scheduleAlertEmails(ctx.db);
  return result;
}

/**
 * Points a record at another asset or location. Reviewers can move it anywhere
 * (location_source becomes reviewer_corrected). The creator of a draft may set
 * the asset later, but only to an asset in the same room.
 */
export async function relinkRecord(ctx: Ctx, input: { recordId: string; assetId?: string | null; locationId?: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId, true);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    const phase = phaseOf(rec.definition, rec.work_status);
    if (phase === 'done' || phase === 'terminal') throw new AppError('CONFLICT', `record is ${rec.work_status}`);

    let locationId = input.locationId ?? rec.location_id;
    let assetId = input.assetId === undefined ? rec.asset_id : input.assetId;
    if (input.locationId) await assertLocationInProject(tx, rec.project_id, input.locationId);
    if (assetId) {
      const asset = await assetInProject(tx, rec.project_id, assetId);
      if (asset.location_id !== locationId) {
        if (!isReviewer(role) || input.locationId) throw new AppError('CONFLICT', `asset ${asset.tag} is not in that location`);
        locationId = asset.location_id; // reviewer moved the door: move the record with it
      }
    }
    const locationChanged = locationId !== rec.location_id;
    if (!isReviewer(role)) {
      const ownDraft = rec.created_by === ctx.userId && phase === 'initial';
      if (!ownDraft || locationChanged) throw notAllowed('only a reviewer can relink this record');
    }
    const [updated] = await tx.query(
      `update records set location_id = $2, asset_id = $3, location_source = $4 where id = $1 returning *`,
      [rec.id, locationId, assetId, locationChanged ? 'reviewer_corrected' : rec.location_source],
    );
    return { record: updated };
  });
}

export interface TransitionInput {
  recordId: string;
  event: string;
  reason?: string;
  instruction?: string;
  ownerId?: string;
  dueDate?: string;
  evidenceId?: string;
  assignedTo?: string;
}

const purposeFor = (t: Transition): LinkPurpose => {
  const req = (t.requires ?? []).find((r) => r.startsWith('evidence:'));
  if (req) return req.split(':')[1] as LinkPurpose;
  return t.effects?.includes('fulfil_evidence_request') ? 'requested_view' : 'supporting';
};

/**
 * Runs one workflow event (approve, dismiss, submit_repair ...). Every rule comes
 * from the record's workflow definition: allowed statuses, roles, party, required
 * inputs and effects. The decision and its inputs are written to History.
 */
export async function transitionRecord(ctx: Ctx, input: TransitionInput) {
  const result = await withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId, true);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    const def = rec.definition;
    const t = checkTransition(def, { event: input.event, status: rec.work_status, role, actorType: ctx.actorType });

    if (t.party && !isReviewer(role)) {
      const p = await partiesOf(tx, rec, ctx.userId);
      const ok = t.party === 'action_owner' ? p.openActionOwner
        : t.party === 'evidence_request_assignee' ? p.requestAssignee
        : p.creator;
      if (!ok) throw notAllowed(`only the ${t.party.replace(/_/g, ' ')} can ${t.event}`);
    }

    // The evidence sent with this event is linked first, so "evidence:<purpose>" can be met in one call.
    if (input.evidenceId) {
      const ev = await one(tx, 'select id, project_id from evidence where id = $1', [input.evidenceId]);
      if (!ev || ev.project_id !== rec.project_id) throw notFound('evidence');
      await tx.query(
        `insert into record_evidence (record_id, evidence_id, purpose, linked_by) values ($1, $2, $3, $4)
         on conflict (record_id, evidence_id) do nothing`,
        [rec.id, ev.id, purposeFor(t), ctx.userId],
      );
    }

    for (const req of t.requires ?? []) {
      if (req === 'reason' && !input.reason?.trim()) throw invalid('a reason is required');
      if (req === 'instruction' && !input.instruction?.trim()) throw invalid('an instruction is required');
      if (req === 'due_date' && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate ?? '')) throw invalid('dueDate (YYYY-MM-DD) is required');
      if (req === 'owner_id') {
        if (!input.ownerId) throw invalid('ownerId is required');
        const m = await one(tx, 'select 1 from project_members where project_id = $1 and user_id = $2', [rec.project_id, input.ownerId]);
        if (!m) throw invalid('the owner must be a project member');
      }
      if (req === 'evidence' && !input.evidenceId) throw invalid('evidenceId is required');
      if (req.startsWith('evidence:')) {
        const purpose = req.split(':')[1];
        const has = await one(tx, 'select 1 from record_evidence where record_id = $1 and purpose = $2 and unlinked_at is null', [rec.id, purpose]);
        if (!has) throw invalid(`${purpose} evidence is required`);
      }
    }

    const effects: Record<string, unknown> = {};
    for (const e of t.effects ?? []) {
      switch (e) {
        case 'create_action': {
          const [a] = await tx.query(
            'insert into actions (record_id, owner_id, instruction, due_date, created_by) values ($1, $2, $3, $4, $5) returning id',
            [rec.id, input.ownerId, input.instruction ?? rec.description ?? null, input.dueDate, ctx.userId],
          );
          effects.actionId = a.id;
          break;
        }
        case 'complete_action':
          await tx.query(`update actions set status = 'completed', completed_at = now() where record_id = $1 and status = 'open'`, [rec.id]);
          break;
        case 'reopen_action': {
          const last = await one(tx, `select id from actions where record_id = $1 and status <> 'cancelled' order by created_at desc limit 1`, [rec.id]);
          if (last) await tx.query(`update actions set status = 'open', completed_at = null where id = $1 and status <> 'open'`, [last.id]);
          break;
        }
        case 'create_evidence_request': {
          const assignedTo = input.assignedTo ?? rec.created_by;
          if (!assignedTo) throw invalid('assignedTo is required');
          const [r] = await tx.query(
            'insert into evidence_requests (record_id, requested_by, assigned_to, instruction) values ($1, $2, $3, $4) returning id',
            [rec.id, ctx.userId, assignedTo, input.instruction],
          );
          effects.requestId = r.id;
          break;
        }
        case 'fulfil_evidence_request':
          await tx.query(
            `update evidence_requests set status = 'fulfilled', fulfilled_evidence_id = $2 where record_id = $1 and status = 'pending'`,
            [rec.id, input.evidenceId],
          );
          break;
        case 'cancel_evidence_requests':
          await tx.query(`update evidence_requests set status = 'cancelled' where record_id = $1 and status = 'pending'`, [rec.id]);
          break;
      }
    }

    await tx.query('select log_decision($1, $2, $3::text::jsonb)', [
      rec.id,
      `decision:${t.event}`,
      JSON.stringify({ reason: input.reason, instruction: input.instruction, owner_id: input.ownerId, due_date: input.dueDate, evidence_id: input.evidenceId, ...effects }),
    ]);
    const [updated] = await tx.query('update records set work_status = $2 where id = $1 returning *', [rec.id, t.to]);
    await alertsForTransition(tx, rec, t, { userId: ctx.userId, role }, input);
    return { record: updated, effects };
  });
  scheduleAlertEmails(ctx.db);
  return result;
}

/** Agent tool submit_for_review: checks the draft is complete. Drafts are the review queue. */
export async function submitForReview(ctx: Ctx, input: { recordId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId, true);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    if (rec.created_by !== ctx.userId && !isReviewer(role)) throw notAllowed('you can only submit your own records');
    if (phaseOf(rec.definition, rec.work_status) !== 'initial') throw new AppError('CONFLICT', `record is already ${rec.work_status}`);
    const missing = missingFields(rec.definition, rec, await linkedKinds(tx, rec.id));
    if (missing.length) throw invalid('required fields are missing', { missingFields: missing, prompts: missing.map((f) => rec.definition.missing_field_prompts?.[f]) });
    await tx.query('select log_decision($1, $2, $3::text::jsonb)', [rec.id, 'submitted_for_review', JSON.stringify({ review: rec.definition.review.on_submit })]);
    return { record: strip(rec), queued: rec.definition.review.on_submit === 'queue' };
  });
}

/** Everything the field record page shows: evidence, decision options, history. */
export async function getRecord(ctx: Ctx, input: { recordId: string }) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const rec = await loadRecord(tx, input.recordId);
    const role = await roleIn(tx, rec.project_id, ctx.userId);
    await assertCanView(tx, rec, role, ctx.userId);

    const evidence = await tx.query(
      `select e.*, re.purpose, re.linked_at, re.linked_by, re.unlinked_at
         from record_evidence re join evidence e on e.id = re.evidence_id
        where re.record_id = $1 order by e.captured_at`,
      [rec.id],
    );
    if (ctx.storage) {
      for (const e of evidence) if (e.file_ref) e.url = await ctx.storage.createDownloadUrl(e.file_ref).catch(() => null);
    }
    const actions = await tx.query('select * from actions where record_id = $1 order by created_at', [rec.id]);
    const requests = await tx.query('select * from evidence_requests where record_id = $1 order by created_at', [rec.id]);
    const history = await tx.query('select * from history where record_id = $1 order by at, id', [rec.id]);
    const paths = await locationPaths(tx, [rec.location_id]);
    const asset = rec.asset_id ? await one(tx, 'select id, tag, type from assets where id = $1', [rec.asset_id]) : null;
    const kinds = evidence.filter((e) => !e.unlinked_at).map((e) => e.kind);

    return {
      record: strip(rec),
      statusLabel: rec.definition.statuses[rec.work_status]?.label ?? rec.work_status,
      typeLabel: rec.definition.title,
      fieldList: fieldOrder(rec.definition).map((k) => ({ key: k, label: rec.definition.fields![k].label, value: fieldValueLabel(rec.definition, k, (rec.fields ?? {})[k]) })),
      phase: phaseOf(rec.definition, rec.work_status),
      statusLabels: Object.fromEntries(Object.entries(rec.definition.statuses).map(([k, v]) => [k, v.label ?? k])),
      locationPath: paths.get(rec.location_id),
      asset,
      evidence,
      actions,
      requests,
      history,
      missingFields: missingFields(rec.definition, rec, kinds),
      availableEvents: availableEvents(rec.definition, rec.work_status, role, ctx.actorType),
      availableTransitions: rec.definition.transitions
        .filter((t) => availableEvents(rec.definition, rec.work_status, role, ctx.actorType).includes(t.event))
        .map((t) => ({ event: t.event, to: t.to, toLabel: rec.definition.statuses[t.to]?.label ?? t.to, requires: t.requires ?? [], party: t.party ?? null })),
      role,
    };
  });
}

interface ListRow {
  id: string; type: string; work_status: string; origin: string; title: string | null; description: string | null;
  location_id: string; asset_id: string | null; created_by: string | null; captured_at: string; received_at: string;
  updated_at: string; asset_tag: string | null; definition: WorkflowDefinition; photo_ref: string | null;
}

/** Lists records for the dashboard. `needsDecision` marks what waits for a reviewer. */
export async function listRecords(
  ctx: Ctx,
  input: { projectId: string; statuses?: string[]; locationId?: string; assetId?: string; openOnly?: boolean; limit?: number; withPhotos?: boolean },
) {
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const rows = await tx.query<ListRow>(
      `select r.id, r.type, r.work_status, r.origin, r.title, r.description, r.location_id, r.asset_id, r.created_by,
              r.captured_at, r.received_at, r.updated_at, a.tag as asset_tag, w.definition,
              (select e.file_ref from record_evidence re join evidence e on e.id = re.evidence_id
                where re.record_id = r.id and re.unlinked_at is null and e.kind = 'photo'
                order by (re.purpose = 'original') desc, e.captured_at limit 1) as photo_ref
         from records r
         join workflow_definitions w on w.id = r.workflow_definition_id
         left join assets a on a.id = r.asset_id
        where r.project_id = $1
          and ($2::text is null or r.work_status = any(string_to_array($2, ',')))
          and ($3::uuid is null or r.location_id = $3)
          and ($4::uuid is null or r.asset_id = $4)
          and (not $5 or w.definition->'statuses'->r.work_status->>'phase' in ('initial', 'active'))
          and ($6 <> 'assignee' or r.created_by = $7
               or exists (select 1 from actions x where x.record_id = r.id and x.owner_id = $7)
               or exists (select 1 from evidence_requests q where q.record_id = r.id and q.assigned_to = $7))
        order by r.captured_at desc
        limit $8`,
      [input.projectId, input.statuses?.length ? input.statuses.join(',') : null, input.locationId ?? null, input.assetId ?? null, input.openOnly ?? false,
       role, ctx.userId, Math.min(input.limit ?? 200, 500)],
    );
    const paths = await locationPaths(tx, [...new Set(rows.map((r) => r.location_id))]);
    const photoUrls = new Map<string, string | null>();
    if (input.withPhotos && ctx.storage) {
      for (const r of rows) if (r.photo_ref) photoUrls.set(r.id, await ctx.storage.createDownloadUrl(r.photo_ref).catch(() => null));
    }
    return {
      records: rows.map(({ definition: def, ...r }) => {
        const reviewerEvents = def.transitions.filter((t) => t.from.includes(r.work_status) && t.roles.includes('reviewer') && !t.party);
        const phase = phaseOf(def, r.work_status);
        return {
          ...r,
          statusLabel: def.statuses[r.work_status]?.label ?? r.work_status,
          typeLabel: def.title,
          phase: phaseOf(def, r.work_status),
          photoUrl: photoUrls.get(r.id) ?? null,
          locationPath: paths.get(r.location_id),
          needsDecision: (phase === 'initial' || phase === 'active') && reviewerEvents.length > 0,
          // Late arrival (offline capture) is visible to the reviewer.
          delayedSeconds: Math.max(0, Math.round((new Date(r.received_at).getTime() - new Date(r.captured_at).getTime()) / 1000)),
        };
      }),
    };
  });
}

/** Agent tool find_open_items: "What is still open here?" with the original photo. */
export async function findOpenItems(ctx: Ctx, input: { projectId: string; locationId?: string; assetId?: string }) {
  if (!input.locationId && !input.assetId) throw invalid('locationId or assetId is required');
  return withActor(ctx.db, actorOf(ctx), async (tx) => {
    const role = await roleIn(tx, input.projectId, ctx.userId);
    const rows = await tx.query(
      `select r.id, r.type, r.work_status, r.description, r.title, r.asset_id, a.tag as asset_tag, r.captured_at,
              w.definition->'statuses'->r.work_status->>'label' as status_label,
              (select e.file_ref from record_evidence re join evidence e on e.id = re.evidence_id
                where re.record_id = r.id and re.purpose = 'original' and re.unlinked_at is null and e.kind = 'photo'
                order by e.captured_at limit 1) as original_photo_ref
         from records r
         join workflow_definitions w on w.id = r.workflow_definition_id
         left join assets a on a.id = r.asset_id
        where r.project_id = $1
          and ($2::uuid is null or r.location_id = $2)
          and ($3::uuid is null or r.asset_id = $3)
          and w.definition->'statuses'->r.work_status->>'phase' in ('initial', 'active')
          and ($4 <> 'assignee' or exists (select 1 from actions x where x.record_id = r.id and x.owner_id = $5))
        order by r.captured_at`,
      [input.projectId, input.locationId ?? null, input.assetId ?? null, role, ctx.userId],
    );
    if (ctx.storage) {
      for (const r of rows) if (r.original_photo_ref) r.original_photo_url = await ctx.storage.createDownloadUrl(r.original_photo_ref).catch(() => null);
    }
    return { records: rows };
  });
}

