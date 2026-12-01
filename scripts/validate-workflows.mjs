// Checks every file in config/workflows/*.json for mistakes that a JSON schema
// cannot catch. The rules live in packages/tools/src/config-check.js (the dashboard
// editor uses the same ones). Run: node scripts/validate-workflows.mjs
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkWorkflow } from '../packages/tools/src/config-check.js';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'workflows');
const errors = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'))) {
  let wf;
  try { wf = JSON.parse(readFileSync(join(dir, file), 'utf8')); } catch (e) { errors.push(`${file}: invalid JSON (${e.message})`); continue; }
  if (file.replace('.json', '') !== wf.workflow) errors.push(`${file}: file name must match "workflow" (${wf.workflow})`);
  for (const m of checkWorkflow(wf)) errors.push(`${file}: ${m}`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log('Workflow files OK');
