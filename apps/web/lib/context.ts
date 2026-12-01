import type { ActorType, Db, Queryable } from './db';
import { one } from './db';
import { notAllowed, notFound } from './errors';
import type { Role, WorkflowDefinition } from './workflow';
import type { FileStorage } from './storage';
import type { Accounts } from './accounts';

/** Everything a service needs to know about the caller. */
export interface Ctx {
  db: Db;
  userId: string;
  actorType: ActorType;
  storage?: FileStorage;
  /** Sign-in accounts, for adding people (People page). */
  accounts?: Accounts;
}

export const actorOf = (ctx: Ctx) => ({ userId: ctx.userId, actorType: ctx.actorType });

/** The caller's role in a project. Not a member = not allowed. */
export async function roleIn(tx: Queryable, projectId: string, userId: string): Promise<Role> {
  const m = await one<{ role: Role }>(tx, 'select role from project_members where project_id = $1 and user_id = $2', [projectId, userId]);
  if (!m) throw notAllowed('you are not a member of this project');
  return m.role;
}

export interface RecordRow {
  id: string;
  client_id: string;
  project_id: string;
  type: string;
  workflow_definition_id: string | null;
  location_id: string;
  asset_id: string | null;
  work_status: string;
  sync_status: string;
  origin: string;
  location_source: string;
  title: string | null;
  description: string | null;
  fields: Record<string, unknown>;
  created_by: string | null;
  captured_at: string;
  received_at: string;
  updated_at: string;
  definition: WorkflowDefinition;
}

/** Loads a record with its workflow definition. `lock` takes a row lock for updates. */
export async function loadRecord(tx: Queryable, id: string, lock = false): Promise<RecordRow> {
  const rec = await one<RecordRow>(
    tx,
    `select r.*, w.definition from records r
       left join workflow_definitions w on w.id = r.workflow_definition_id
      where r.id = $1 ${lock ? 'for update of r' : ''}`,
    [id],
  );
  if (!rec) throw notFound('record');
  if (!rec.definition) throw notFound('workflow definition for record');
  return rec;
}

/** Is the caller a named party on this record (creator, action owner, request assignee)? */
export async function partiesOf(tx: Queryable, rec: RecordRow, userId: string) {
  const [a] = await tx.query<{ owner: boolean; open_owner: boolean; req: boolean }>(
    `select
       exists (select 1 from actions where record_id = $1 and owner_id = $2) as owner,
       exists (select 1 from actions where record_id = $1 and owner_id = $2 and status = 'open') as open_owner,
       exists (select 1 from evidence_requests where record_id = $1 and assigned_to = $2 and status = 'pending') as req`,
    [rec.id, userId],
  );
  return {
    creator: rec.created_by === userId,
    actionOwner: a.owner,
    openActionOwner: a.open_owner,
    requestAssignee: a.req,
  };
}

/** Assignees only see records they have work on. Everyone else in the project sees all. */
export async function assertCanView(tx: Queryable, rec: RecordRow, role: Role, userId: string) {
  if (role !== 'assignee') return;
  const p = await partiesOf(tx, rec, userId);
  if (!p.actionOwner && !p.requestAssignee && !p.creator) throw notAllowed('this record is not assigned to you');
}
