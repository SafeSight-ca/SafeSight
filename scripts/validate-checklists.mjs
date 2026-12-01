// Checks config/checklists/*.json for mistakes a JSON schema cannot catch. The rules
// live in packages/tools/src/config-check.js (the dashboard editor uses the same ones).
// Run: node scripts/validate-checklists.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkChecklist } from '../packages/tools/src/config-check.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsonFiles = (d) => readdirSync(join(root, 'config', d)).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'));
const workflows = Object.fromEntries(jsonFiles('workflows').map((f) => {
  const wf = JSON.parse(readFileSync(join(root, 'config', 'workflows', f), 'utf8'));
  return [wf.workflow, wf];
}));
const errors = [];
for (const file of jsonFiles('checklists')) {
  let c;
  try { c = JSON.parse(readFileSync(join(root, 'config', 'checklists', file), 'utf8')); } catch (e) { errors.push(`${file}: invalid JSON (${e.message})`); continue; }
  if (file.replace('.json', '') !== c.checklist) errors.push(`${file}: file name must match "checklist" (${c.checklist})`);
  for (const m of checkChecklist(c, workflows)) errors.push(`${file}: ${m}`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('Checklist files OK');
