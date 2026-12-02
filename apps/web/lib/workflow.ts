/**
 * Workflow engine. All task rules come from the workflow definition
 * (config/workflows/*.json, stored in workflow_definitions). Nothing here is
 * specific to deficiencies.
 */
import { AppError, invalid, notAllowed } from './errors';
import type { ActorType } from './db';

export type Role = 'worker' | 'reviewer' | 'assignee' | 'admin';
export type Phase = 'initial' | 'active' | 'done' | 'terminal';
export type Effect =
  | 'create_action' | 'complete_action' | 'reopen_action'
  | 'create_evidence_request' | 'fulfil_evidence_request' | 'cancel_evidence_requests';
export type Party = 'action_owner' | 'evidence_request_assignee' | 'record_creator';

export interface Transition {
  event: string;
  from: string[];
  to: string;
  roles: Role[];
  party?: Party;
  requires?: string[];
  effects?: Effect[];
  agent_allowed: boolean;
}

export interface FieldDefinition {
  label: string;
  type: 'choice' | 'text' | 'number';
  options?: string[];
  option_labels?: Record<string, string>;
  unit?: string;
}

export interface WorkflowDefinition {
  workflow: string;
  version: number;
  title: string;
  /** When to use this record type (the agent reads it to choose). */
  description?: string;
  /** Fields beyond location, asset, description and photo. */
  fields?: Record<string, FieldDefinition>;
  required_fields: string[];
  missing_field_prompts?: Record<string, string>;
  statuses: Record<string, { label: string; phase: Phase }>;
  transitions: Transition[];
  review: { required_role?: Role; on_submit: 'queue' | 'file' };
  /** A record matching this is urgent: every supervisor is alerted at once (for example risk_level "high"). */
  urgent_when?: { field: string; values: string[] };
}

/** Reviewers and admins may act for any reviewer step. */
export function roleMatches(role: Role, allowed: Role[]): boolean {
  return allowed.includes(role) || (role === 'admin' && allowed.includes('reviewer'));
}

export function isReviewer(role: Role): boolean {
  return role === 'reviewer' || role === 'admin';
}

export function initialStatus(def: WorkflowDefinition): string {
  const s = Object.entries(def.statuses).find(([, v]) => v.phase === 'initial');
  if (!s) throw new AppError('INVALID', `workflow ${def.workflow} has no initial status`);
  return s[0];
}

export function phaseOf(def: WorkflowDefinition, status: string): Phase {
  return def.statuses[status]?.phase ?? 'terminal';
}

/** Statuses that count as "still open" (not done, not dismissed). */
export function openStatuses(def: WorkflowDefinition): string[] {
  return Object.entries(def.statuses)
    .filter(([, v]) => v.phase === 'initial' || v.phase === 'active')
    .map(([k]) => k);
}

/** Events this caller could run now. Used to show buttons in the dashboard. */
export function availableEvents(def: WorkflowDefinition, status: string, role: Role, actorType: ActorType): string[] {
  return def.transitions
    .filter((t) => t.from.includes(status) && roleMatches(role, t.roles) && (actorType === 'user' || t.agent_allowed))
    .map((t) => t.event);
}

/** Finds the transition for this event and checks status, role and agent rules. */
export function checkTransition(
  def: WorkflowDefinition,
  args: { event: string; status: string; role: Role; actorType: ActorType },
): Transition {
  const t = def.transitions.find((x) => x.event === args.event);
  if (!t) throw invalid(`unknown event "${args.event}" for workflow ${def.workflow}`);
  if (!t.from.includes(args.status)) {
    throw new AppError('CONFLICT', `cannot ${args.event} a record that is ${args.status}`);
  }
  if (!roleMatches(args.role, t.roles)) throw notAllowed(`role ${args.role} cannot ${args.event}`);
  // Design rule 3/6: the AI only drafts. Decisions need a person.
  if (args.actorType === 'ai' && !t.agent_allowed) throw notAllowed(`the AI agent cannot ${args.event}; a person must do it`);
  return t;
}

/** Required fields that are still missing on a record. */
export function missingFields(
  def: WorkflowDefinition,
  rec: { location_id?: string | null; asset_id?: string | null; title?: string | null; description?: string | null; fields?: Record<string, unknown> },
  evidenceKinds: string[],
): string[] {
  return def.required_fields.filter((f) => {
    switch (f) {
      case 'location': return !rec.location_id;
      case 'asset': return !rec.asset_id;
      case 'description': return !rec.description?.trim();
      case 'title': return !rec.title?.trim();
      case 'photo': return !evidenceKinds.includes('photo');
      case 'voice_note': return !evidenceKinds.includes('voice_note');
      default: {
        const v = rec.fields?.[f];
        return v === undefined || v === null || v === '';
      }
    }
  });
}

/**
 * Checks record field values against the workflow's field definitions: choices from
 * their options, numbers as numbers. A workflow that defines fields accepts only
 * those; one that defines none keeps free fields as before (API clients rely on it).
 */
export function validateFields(def: WorkflowDefinition, fields: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries(fields ?? {})) {
    const f = def.fields?.[name];
    if (!f) {
      if (def.fields && Object.keys(def.fields).length) throw invalid(`unknown field "${name}" for ${def.title}`);
      out[name] = raw;
      continue;
    }
    if (raw === null || raw === '') { out[name] = null; continue; }
    if (f.type === 'choice') {
      const v = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
      const match = f.options!.find((o) => o === v) ?? f.options!.find((o) => f.option_labels?.[o]?.toLowerCase() === String(raw).trim().toLowerCase());
      if (!match) throw invalid(`${f.label} must be one of: ${f.options!.map((o) => f.option_labels?.[o] ?? o).join(', ')}`);
      out[name] = match;
    } else if (f.type === 'number') {
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(n)) throw invalid(`${f.label} must be a number`);
      out[name] = n;
    } else {
      out[name] = String(raw).trim();
    }
  }
  return out;
}

/** "Hazard type: Fall from height" for display and for the agent. */
export function fieldValueLabel(def: WorkflowDefinition, name: string, value: unknown): string {
  const f = def.fields?.[name];
  if (value === null || value === undefined || value === '') return '';
  if (f?.type === 'choice') return f.option_labels?.[String(value)] ?? String(value);
  return `${value}${f?.unit ? ` ${f.unit}` : ''}`;
}

/** Field names in the order people expect: as listed in required_fields, then the rest (jsonb does not keep key order). */
export function fieldOrder(def: WorkflowDefinition): string[] {
  const names = Object.keys(def.fields ?? {});
  const at = (n: string) => { const i = def.required_fields.indexOf(n); return i < 0 ? 1e6 : i; };
  return names.sort((a, b) => at(a) - at(b) || a.localeCompare(b));
}
