// Prints SQL that loads config/workflows/*.json into workflow_definitions.
// A version is never overwritten (records pin the version they followed):
// to change a workflow, add a new "version" number in the file.
// Usage: node scripts/workflows-to-sql.mjs [project_uuid]  |  psql "$DATABASE_URL"
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectId = process.argv[2] ?? 'a0000000-0000-4000-8000-000000000001'; // demo project
if (!/^[0-9a-f-]{36}$/i.test(projectId)) { console.error('project id must be a UUID'); process.exit(1); }

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'workflows');
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'))) {
  const wf = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const { $schema, ...definition } = wf;
  const json = JSON.stringify(definition);
  if (json.includes('$wf$')) throw new Error(`${file} contains the quote tag $wf$`);
  console.log(`insert into workflow_definitions (project_id, workflow_type, version, definition)
values ('${projectId}', '${wf.workflow}', ${wf.version}, $wf$${json}$wf$::jsonb)
on conflict (project_id, workflow_type, version) do nothing;`);
}
