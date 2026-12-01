// Sets up (or updates) the Supabase database in one command:
//   1. runs every supabase/migrations/*.sql not yet applied (tracked in safesight_migrations)
//   2. loads the demo seed data if the database has no projects yet
//   3. loads config/workflows/*.json and config/checklists/*.json (a published version is never overwritten)
// Run from the repo root:  npm run db:setup     (needs DATABASE_URL in .env)
import postgres from 'postgres';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set (put it in .env)'); process.exit(1); }
const sql = postgres(url, { prepare: false, max: 1, onnotice: () => {} });

try {
  await sql.unsafe('create table if not exists safesight_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await sql`select name from safesight_migrations`).map((r) => r.name));
  for (const f of readdirSync(join(root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(f)) { console.log(`  skip  ${f} (already applied)`); continue; }
    await sql.begin(async (tx) => {
      await tx.unsafe(readFileSync(join(root, 'supabase/migrations', f), 'utf8'));
      await tx`insert into safesight_migrations (name) values (${f})`;
    });
    console.log(`  apply ${f}`);
  }
  // Nobody reads this table through the Supabase API.
  await sql.unsafe('alter table safesight_migrations enable row level security');

  const [{ n }] = await sql`select count(*)::int as n from projects`;
  if (n === 0) {
    await sql.unsafe(readFileSync(join(root, 'supabase/seed.sql'), 'utf8'));
    console.log('  seed  demo data loaded (Demo Tower, Room 214, door D214A)');
  } else {
    console.log('  skip  seed (projects already exist)');
  }

  const wf = execFileSync('node', [join(root, 'scripts/workflows-to-sql.mjs')], { encoding: 'utf8' });
  await sql.unsafe(wf);
  const rows = await sql`select workflow_type, max(version) as v from workflow_definitions group by 1 order by 1`;
  console.log(`  load  workflows: ${rows.map((r) => `${r.workflow_type} v${r.v}`).join(', ')}`);
  await sql.unsafe(execFileSync('node', [join(root, 'scripts/checklists-to-sql.mjs')], { encoding: 'utf8' }));
  const cl = await sql`select checklist, max(version) as v from checklist_templates group by 1 order by 1`;
  console.log(`  load  checklists: ${cl.map((r) => `${r.checklist} v${r.v}`).join(', ')}`);
  console.log('Database ready. Next: npm run db:users');
} catch (e) {
  console.error(`Setup failed: ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
