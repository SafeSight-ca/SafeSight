-- Watch mode (hazard step 5): who allowed or stopped it on a project, and whether the AI
-- had passed the Watch mode gate then. Each person's own switches are in watch_mode_log (0010).
create table watch_mode_project_log (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects (id) on delete cascade,
  allowed     boolean not null,
  -- Allowed before any model passed the gate (a test, chosen on purpose by an admin).
  before_gate boolean not null default false,
  changed_by  uuid references profiles (id),
  created_at  timestamptz not null default now()
);
create index watch_mode_project_log_idx on watch_mode_project_log (project_id, created_at desc);
create index watch_mode_log_idx on watch_mode_log (project_id, created_at desc);

alter table watch_mode_project_log enable row level security;
create policy watch_mode_project_log_read on watch_mode_project_log for select to authenticated using (is_project_member(project_id));
