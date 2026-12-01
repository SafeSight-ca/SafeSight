// Checks every file in config/workflows/*.json for mistakes that a JSON
// schema cannot catch. No dependencies. Run: node scripts/validate-workflows.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'workflows');
const ROLES = new Set(['worker', 'reviewer', 'assignee', 'admin']);
const EFFECTS = new Set(['create_action', 'complete_action', 'reopen_action', 'create_evidence_request', 'fulfil_evidence_request', 'cancel_evidence_requests']);
const PARTIES = new Set(['action_owner', 'evidence_request_assignee', 'record_creator']);
const REQUIRES = /^(instruction|reason|owner_id|due_date|evidence|evidence:(original|repair|requested_view|supporting))$/;
const errors = [];

for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'))) {
  const err = (msg) => errors.push(`${file}: ${msg}`);
  let wf;
  try { wf = JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch (e) { err(`invalid JSON (${e.message})`); continue; }

  const statuses = wf.statuses ?? {};
  const names = Object.keys(statuses);
  if (file.replace('.json', '') !== wf.workflow) err(`file name must match "workflow" (${wf.workflow})`);
  if (!Number.isInteger(wf.version) || wf.version < 1) err('version must be a positive integer');

  const initial = names.filter((n) => statuses[n].phase === 'initial');
  if (initial.length !== 1) err(`exactly one status must have phase "initial" (found ${initial.length})`);
  if (!names.some((n) => ['done', 'terminal'].includes(statuses[n].phase))) err('no "done" or "terminal" status');

  const events = new Set();
  const reachable = new Set(initial);
  for (const t of wf.transitions ?? []) {
    if (events.has(t.event)) err(`duplicate event "${t.event}"`);
    events.add(t.event);
    for (const s of [...t.from, t.to]) if (!statuses[s]) err(`event "${t.event}" uses unknown status "${s}"`);
    for (const r of t.roles) if (!ROLES.has(r)) err(`event "${t.event}" uses unknown role "${r}"`);
    for (const e of t.effects ?? []) if (!EFFECTS.has(e)) err(`event "${t.event}" uses unknown effect "${e}"`);
    for (const q of t.requires ?? []) if (!REQUIRES.test(q)) err(`event "${t.event}" has unknown requirement "${q}"`);
    if (t.party && !PARTIES.has(t.party)) err(`event "${t.event}" uses unknown party "${t.party}"`);
    if ((t.effects ?? []).includes('create_action') && !(t.requires ?? []).includes('owner_id')) err(`event "${t.event}" creates an action but does not require owner_id`);
    // Design rule 6: the agent only drafts. It may not run a reviewer-only decision.
    if (t.agent_allowed && t.roles.every((r) => r === 'reviewer')) err(`event "${t.event}" is reviewer-only but agent_allowed is true`);
    if (statuses[t.to]?.phase === 'initial' && t.from.includes(t.to)) err(`event "${t.event}" loops on the initial status`);
  }
  // Every status must be reachable from the initial status.
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of wf.transitions ?? []) {
      if (t.from.some((s) => reachable.has(s)) && !reachable.has(t.to)) { reachable.add(t.to); grew = true; }
    }
  }
  for (const n of names) if (!reachable.has(n)) err(`status "${n}" can never be reached`);
  // Every non-terminal status must have a way out.
  for (const n of names) {
    if (statuses[n].phase !== 'terminal' && !(wf.transitions ?? []).some((t) => t.from.includes(n))) err(`status "${n}" has no way out and is not terminal`);
  }
  // Record fields: choices need options; required custom fields must be defined.
  const BUILT_IN = new Set(['location', 'asset', 'description', 'title', 'photo', 'voice_note']);
  for (const [name, f] of Object.entries(wf.fields ?? {})) {
    if (BUILT_IN.has(name)) err(`field "${name}" is built in; do not define it under "fields"`);
    if (f.type === 'choice' && !(f.options?.length >= 2)) err(`field "${name}" is a choice but has fewer than 2 options`);
    if (f.type !== 'choice' && f.options) err(`field "${name}" has options but is not a choice`);
  }
  for (const f of wf.required_fields ?? []) {
    if (!BUILT_IN.has(f) && !(wf.fields ?? {})[f]) err(`required field "${f}" is not defined under "fields"`);
  }
  // Prompts must exist for every required field.
  for (const f of wf.required_fields ?? []) {
    if (wf.missing_field_prompts && !wf.missing_field_prompts[f]) err(`no missing_field_prompts entry for required field "${f}"`);
  }
}

if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('Workflow files OK');
