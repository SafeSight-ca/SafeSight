// Checks config/checklists/*.json for mistakes a JSON schema cannot catch. Run: node scripts/validate-checklists.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'config', 'checklists');
const workflows = new Set(readdirSync(join(root, 'config', 'workflows')).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json')).map((f) => f.replace('.json', '')));
const ANSWERS = new Set(['pass_fail', 'pass_fail_na', 'reading', 'photo']);
const errors = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'))) {
  const err = (m) => errors.push(`${file}: ${m}`);
  let c;
  try { c = JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch (e) { err(`invalid JSON (${e.message})`); continue; }
  if (file.replace('.json', '') !== c.checklist) err(`file name must match "checklist" (${c.checklist})`);
  if (!Number.isInteger(c.version) || c.version < 1) err('version must be a positive integer');
  if (!Array.isArray(c.steps) || !c.steps.length) { err('no steps'); continue; }
  const ids = new Set();
  for (const s of c.steps) {
    if (ids.has(s.id)) err(`duplicate step "${s.id}"`);
    ids.add(s.id);
    if (!ANSWERS.has(s.answer)) err(`step "${s.id}" has unknown answer type "${s.answer}"`);
    if (!s.ask || s.ask.length > 140) err(`step "${s.id}" needs a short "ask" (spoken question)`);
    if (s.answer === 'reading' && s.min === undefined && s.max === undefined) err(`reading step "${s.id}" needs min or max`);
    if (s.answer !== 'reading' && (s.min !== undefined || s.max !== undefined)) err(`step "${s.id}" has min/max but is not a reading`);
    if (s.answer === 'photo' && s.photo !== 'always') err(`photo step "${s.id}" must have "photo": "always"`);
    if (s.on_fail && !workflows.has(s.on_fail.create)) err(`step "${s.id}" creates unknown record type "${s.on_fail.create}"`);
    if (s.on_fail && s.answer === 'photo') err(`photo step "${s.id}" cannot fail`);
  }
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('Checklist files OK');
