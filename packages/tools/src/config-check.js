// Checks workflow and checklist definitions for mistakes a JSON schema cannot catch.
// Plain JavaScript with no dependencies, so the same rules run in the command-line
// validators (scripts/validate-*.mjs) and in the dashboard editor before a save.

const ROLES = new Set(['worker', 'reviewer', 'assignee', 'admin']);
const PHASES = new Set(['initial', 'active', 'done', 'terminal']);
const EFFECTS = new Set(['create_action', 'complete_action', 'reopen_action', 'create_evidence_request', 'fulfil_evidence_request', 'cancel_evidence_requests']);
const PARTIES = new Set(['action_owner', 'evidence_request_assignee', 'record_creator']);
const REQUIRES = /^(instruction|reason|owner_id|due_date|evidence|evidence:(original|repair|requested_view|supporting))$/;
const BUILT_IN_FIELDS = new Set(['location', 'asset', 'description', 'title', 'photo', 'voice_note']);
const FIELD_TYPES = new Set(['choice', 'text', 'number']);
const ANSWERS = new Set(['pass_fail', 'pass_fail_na', 'reading', 'photo']);
const SLUG = /^[a-z][a-z0-9_]*$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Returns a list of problems with one workflow definition (empty when it is fine). */
export function checkWorkflow(wf) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!isObj(wf)) return ['the workflow must be a JSON object'];
  if (typeof wf.workflow !== 'string' || !SLUG.test(wf.workflow)) err('"workflow" must be a short name in lower case, like "deficiency"');
  if (!Number.isInteger(wf.version) || wf.version < 1) err('"version" must be a whole number, 1 or more');
  if (typeof wf.title !== 'string' || !wf.title.trim()) err('"title" is missing');
  if (!isObj(wf.statuses)) return [...errors, '"statuses" is missing'];
  if (!Array.isArray(wf.transitions)) return [...errors, '"transitions" is missing'];

  const statuses = wf.statuses;
  const names = Object.keys(statuses);
  for (const n of names) {
    if (!isObj(statuses[n]) || !statuses[n].label) err(`status "${n}" needs a label`);
    else if (!PHASES.has(statuses[n].phase)) err(`status "${n}" has unknown phase "${statuses[n].phase}"`);
  }
  const initial = names.filter((n) => statuses[n]?.phase === 'initial');
  if (initial.length !== 1) err(`exactly one status must have phase "initial" (found ${initial.length})`);
  if (!names.some((n) => ['done', 'terminal'].includes(statuses[n]?.phase))) err('no "done" or "terminal" status');

  const events = new Set();
  for (const t of wf.transitions) {
    if (!isObj(t) || typeof t.event !== 'string') { err('every transition needs an "event"'); continue; }
    if (events.has(t.event)) err(`duplicate event "${t.event}"`);
    events.add(t.event);
    if (!Array.isArray(t.from) || !t.from.length) err(`event "${t.event}" needs "from" statuses`);
    if (!Array.isArray(t.roles) || !t.roles.length) err(`event "${t.event}" needs "roles"`);
    if (typeof t.agent_allowed !== 'boolean') err(`event "${t.event}" needs "agent_allowed": true or false`);
    for (const s of [...(t.from ?? []), t.to]) if (!statuses[s]) err(`event "${t.event}" uses unknown status "${s}"`);
    for (const r of t.roles ?? []) if (!ROLES.has(r)) err(`event "${t.event}" uses unknown role "${r}"`);
    for (const e of t.effects ?? []) if (!EFFECTS.has(e)) err(`event "${t.event}" uses unknown effect "${e}"`);
    for (const q of t.requires ?? []) if (!REQUIRES.test(q)) err(`event "${t.event}" has unknown requirement "${q}"`);
    if (t.party && !PARTIES.has(t.party)) err(`event "${t.event}" uses unknown party "${t.party}"`);
    if ((t.effects ?? []).includes('create_action') && !(t.requires ?? []).includes('owner_id')) err(`event "${t.event}" creates an action but does not require owner_id`);
    // Design rule: the agent only drafts. It may not run a reviewer-only decision.
    if (t.agent_allowed && (t.roles ?? []).length && t.roles.every((r) => r === 'reviewer' || r === 'admin')) err(`event "${t.event}" is for reviewers only, so agent_allowed must be false`);
    if (statuses[t.to]?.phase === 'initial' && (t.from ?? []).includes(t.to)) err(`event "${t.event}" loops on the initial status`);
  }
  // Every status must be reachable from the initial status.
  const reachable = new Set(initial);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of wf.transitions) {
      if ((t.from ?? []).some((s) => reachable.has(s)) && t.to && !reachable.has(t.to)) { reachable.add(t.to); grew = true; }
    }
  }
  for (const n of names) if (!reachable.has(n)) err(`status "${n}" can never be reached`);
  for (const n of names) {
    if (statuses[n]?.phase !== 'terminal' && !wf.transitions.some((t) => (t.from ?? []).includes(n))) err(`status "${n}" has no way out and is not terminal`);
  }
  // Record fields: choices need options; required custom fields must be defined.
  for (const [name, f] of Object.entries(wf.fields ?? {})) {
    if (BUILT_IN_FIELDS.has(name)) err(`field "${name}" is built in; do not define it under "fields"`);
    if (!SLUG.test(name)) err(`field name "${name}" must be lower case letters, numbers and _`);
    if (!isObj(f) || !f.label) { err(`field "${name}" needs a label`); continue; }
    if (!FIELD_TYPES.has(f.type)) err(`field "${name}" has unknown type "${f.type}"`);
    if (f.type === 'choice' && !(f.options?.length >= 2)) err(`field "${name}" is a choice but has fewer than 2 options`);
    if (f.type !== 'choice' && f.options) err(`field "${name}" has options but is not a choice`);
  }
  if (wf.urgent_when !== undefined) {
    const u = wf.urgent_when;
    const f = isObj(u) ? (wf.fields ?? {})[u.field] : undefined;
    if (!isObj(u) || typeof u.field !== 'string' || !Array.isArray(u.values) || !u.values.length) err('"urgent_when" needs a "field" and a list of "values"');
    else if (!f) err(`"urgent_when" uses field "${u.field}", which is not defined under "fields"`);
    else if (f.type === 'choice') for (const v of u.values) if (!(f.options ?? []).includes(v)) err(`"urgent_when" value "${v}" is not an option of "${u.field}"`);
  }
  for (const f of wf.required_fields ?? []) {
    if (!BUILT_IN_FIELDS.has(f) && !(wf.fields ?? {})[f]) err(`required field "${f}" is not defined under "fields"`);
    if (wf.missing_field_prompts && !wf.missing_field_prompts[f]) err(`no missing_field_prompts entry for required field "${f}"`);
  }
  return errors;
}

/**
 * Returns a list of problems with one checklist definition. `workflows` maps a
 * record type to its definition, to check what a failed step creates.
 */
export function checkChecklist(c, workflows = {}) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!isObj(c)) return ['the checklist must be a JSON object'];
  if (typeof c.checklist !== 'string' || !SLUG.test(c.checklist)) err('"checklist" must be a short name in lower case, like "door_commissioning"');
  if (!Number.isInteger(c.version) || c.version < 1) err('"version" must be a whole number, 1 or more');
  if (typeof c.title !== 'string' || !c.title.trim()) err('"title" is missing');
  const scope = c.scope ?? 'asset';
  if (scope !== 'asset' && scope !== 'location') err('"scope" must be "asset" or "location"');
  if (scope === 'location' && c.applies_to?.asset_type) err('a checklist for a room (scope "location") cannot set applies_to.asset_type');
  if (!Array.isArray(c.steps) || !c.steps.length) return [...errors, 'a checklist needs at least one step'];
  const ids = new Set();
  for (const [i, s] of c.steps.entries()) {
    const name = s?.id ? `step "${s.id}"` : `step ${i + 1}`;
    if (!isObj(s)) { err(`${name} is not an object`); continue; }
    if (typeof s.id !== 'string' || !SLUG.test(s.id)) err(`${name} needs an id in lower case, like "latch"`);
    if (ids.has(s.id)) err(`duplicate step "${s.id}"`);
    ids.add(s.id);
    if (!s.text?.trim()) err(`${name} needs "text" (the check as written on the form)`);
    if (!s.ask?.trim() || s.ask.length > 140) err(`${name} needs a short "ask" (the spoken question, 140 characters at most)`);
    if (!ANSWERS.has(s.answer)) err(`${name} has unknown answer type "${s.answer}"`);
    if (s.photo !== undefined && !['always', 'on_fail', 'never'].includes(s.photo)) err(`${name} has unknown photo rule "${s.photo}"`);
    if (s.answer === 'reading' && s.min === undefined && s.max === undefined) err(`reading ${name} needs min or max`);
    if (s.answer === 'reading' && s.min !== undefined && s.max !== undefined && s.min > s.max) err(`${name} has min above max`);
    if (s.answer !== 'reading' && (s.min !== undefined || s.max !== undefined)) err(`${name} has min/max but is not a reading`);
    if (s.answer === 'photo' && s.photo !== 'always') err(`photo ${name} must have "photo": "always"`);
    if (s.on_fail) {
      if (s.answer === 'photo') err(`photo ${name} cannot fail`);
      const wf = workflows[s.on_fail.create];
      if (!wf) { err(`${name} creates unknown record type "${s.on_fail.create}"`); continue; }
      for (const [k, v] of Object.entries(s.on_fail.fields ?? {})) {
        const f = wf.fields?.[k];
        if (!f) err(`${name} sets field "${k}", which ${s.on_fail.create} does not have`);
        else if (f.type === 'choice' && !f.options.includes(v)) err(`${name} sets ${k} to "${v}"; choose one of: ${f.options.join(', ')}`);
      }
    }
  }
  return errors;
}
