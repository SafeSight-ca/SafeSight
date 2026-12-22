/** Words people see. Event names come from the workflow config; unknown ones are shown readable. */
const words = (s: string) => s.replace(/[_:]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export const EVENT_BUTTON: Record<string, string> = {
  approve: 'Approve and assign',
  dismiss: 'Dismiss',
  request_evidence: 'Ask for a photo',
  evidence_added: 'Add the requested photo',
  submit_repair: 'Submit repair',
  accept_repair: 'Accept repair and close',
  request_rework: 'Ask for more work',
  reopen: 'Reopen',
};
export const eventButton = (e: string) => EVENT_BUTTON[e] ?? words(e);

export const REQUIRE_LABEL: Record<string, string> = {
  reason: 'Reason',
  instruction: 'Instruction',
  owner_id: 'Assign to',
  due_date: 'Due date',
};

const HISTORY: Record<string, string> = {
  record_created: 'Record created',
  status_changed: 'Status changed',
  fields_edited: 'Details edited',
  asset_relinked: 'Moved to another asset',
  location_relinked: 'Moved to another location',
  origin_changed: 'AI suggestion reviewed',
  evidence_linked: 'Evidence added',
  evidence_unlinked: 'Evidence removed',
  action_assigned: 'Work assigned',
  action_completed: 'Work marked done',
  action_open: 'Work reopened',
  action_cancelled: 'Work cancelled',
  evidence_requested: 'Photo requested',
  evidence_request_fulfilled: 'Requested photo received',
  evidence_request_cancelled: 'Photo request cancelled',
  submitted_for_review: 'Submitted for review',
};
export function historyLabel(event: string): string {
  if (event.startsWith('decision:')) return `Decision: ${eventButton(event.slice(9)).toLowerCase()}`;
  return HISTORY[event] ?? words(event);
}

export const ORIGIN_LABEL: Record<string, string> = {
  crew_identified: 'Found by the crew',
  ai_suggested_crew_accepted: 'AI suggestion, accepted by a person',
  ai_suggested_pending: 'AI suggestion, not yet reviewed',
  ai_suggested_reviewer_accepted: 'AI suggestion, accepted by a supervisor',
};
export const SOURCE_LABEL: Record<string, string> = {
  voice_confirmed: 'Confirmed by voice',
  qr_scanned: 'QR code scanned',
  camera_suggested_confirmed: 'Camera suggested, person confirmed',
  reviewer_corrected: 'Corrected by a reviewer',
};
export const PURPOSE_LABEL: Record<string, string> = {
  original: 'Original',
  repair: 'Repair',
  requested_view: 'Requested view',
  supporting: 'Supporting',
};

/** The one-line detail shown under a History entry (dashboard and PDF report). */
export function historyDetail(h: { event: string; details?: unknown }, name: (id: string | null) => string, labels: Record<string, string>): string {
  const d = (h.details ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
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
  return parts.filter(Boolean).join(' · ');
}

/** A calendar date (a due date) with no time zone shift: "Dec 10, 2026". */
export const fmtDay = (s: string | Date) => new Date(`${(s instanceof Date ? s.toISOString() : String(s)).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
