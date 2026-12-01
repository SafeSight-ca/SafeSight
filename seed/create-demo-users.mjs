// Creates the four demo users in Supabase Auth, their profiles, and their
// project roles. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.
// Passwords are random and printed once to a git-ignored file: seed/.demo-users.json
// Run after supabase/seed.sql:  node --env-file=.env seed/create-demo-users.mjs
import { createClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) { console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY'); process.exit(1); }

const PROJECT_ID = 'a0000000-0000-4000-8000-000000000001';
const people = [
  { name: 'Worker A',        email: 'worker-a@safesight.test',   role: 'worker' },
  { name: 'Worker B',        email: 'worker-b@safesight.test',   role: 'worker' },
  { name: 'Supervisor',      email: 'supervisor@safesight.test', role: 'reviewer' },
  { name: 'Door contractor', email: 'contractor@safesight.test', role: 'assignee' },
];

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const out = [];
for (const p of people) {
  const password = randomBytes(12).toString('base64url');
  const { data, error } = await sb.auth.admin.createUser({ email: p.email, password, email_confirm: true });
  if (error) { console.error(`${p.email}: ${error.message}`); continue; }
  const id = data.user.id;
  const a = await sb.from('profiles').upsert({ id, name: p.name, email: p.email });
  const b = await sb.from('project_members').upsert({ project_id: PROJECT_ID, user_id: id, role: p.role });
  if (a.error || b.error) { console.error(`${p.email}: ${(a.error ?? b.error).message}`); continue; }
  out.push({ ...p, id, password });
  console.log(`created ${p.email} (${p.role})`);
}
writeFileSync(new URL('./.demo-users.json', import.meta.url), JSON.stringify(out, null, 2));
console.log('Passwords saved to seed/.demo-users.json (git-ignored).');
