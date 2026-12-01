// Prints SQL that loads config/checklists/*.json into checklist_templates.
// A version is never overwritten (runs pin the version they followed).
// Usage: node scripts/checklists-to-sql.mjs [project_uuid]  |  psql "$DATABASE_URL"
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectId = process.argv[2] ?? 'a0000000-0000-4000-8000-000000000001'; // demo project
if (!/^[0-9a-f-]{36}$/i.test(projectId)) { console.error('project id must be a UUID'); process.exit(1); }

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'checklists');
for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.schema.json'))) {
  const c = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const { $schema, ...definition } = c;
  const json = JSON.stringify(definition);
  if (json.includes('$cl$')) throw new Error(`${file} contains the quote tag $cl$`);
  console.log(`insert into checklist_templates (project_id, checklist, version, definition)
values ('${projectId}', '${c.checklist}', ${c.version}, $cl$${json}$cl$::jsonb)
on conflict (project_id, checklist, version) do nothing;`);
}
