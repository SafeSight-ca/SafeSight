-- Phase 8, part 2: step-by-step checklists (for example door commissioning).
-- A template comes from config/checklists/*.json (versions are never overwritten,
-- like workflows). A run is one checklist on one asset. Answers are append-only:
-- a corrected answer is a new row, and the latest row for a step counts.

create table checklist_templates (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects (id),
  checklist   text not null,
  version     integer not null,
  definition  jsonb not null,
  created_at  timestamptz not null default now(),
  unique (project_id, checklist, version)
);

create table checklist_runs (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references projects (id),
  template_id  uuid not null references checklist_templates (id),
  asset_id     uuid references assets (id),
  location_id  uuid not null references locations (id),
  status       text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  started_by   uuid not null references profiles (id),
  started_at   timestamptz not null default now(),
  completed_at timestamptz
);
create index checklist_runs_project_idx on checklist_runs (project_id, started_at desc);
-- One open run of a checklist per asset: a second person continues the same run.
create unique index checklist_runs_one_open_idx on checklist_runs (template_id, asset_id) where status = 'in_progress';

create table checklist_answers (
  id          uuid primary key default gen_random_uuid(),
  run_id      uuid not null references checklist_runs (id),
  step_id     text not null,
  result      text not null check (result in ('pass', 'fail', 'na', 'done')),
  value       numeric,
  note        text,
  evidence_id uuid references evidence (id),
  record_id   uuid references records (id),          -- the deficiency a failed step created
  answered_by uuid not null references profiles (id),
  actor_type  text not null default 'user',
  answered_at timestamptz not null default now()
);
create index checklist_answers_run_idx on checklist_answers (run_id, step_id, answered_at desc);

create trigger checklist_answers_append_only
  before update or delete on checklist_answers
  for each row execute function forbid_mutation();

alter table checklist_templates enable row level security;
alter table checklist_runs      enable row level security;
alter table checklist_answers   enable row level security;
create policy checklist_templates_read on checklist_templates for select to authenticated using (is_project_member(project_id));
create policy checklist_runs_read      on checklist_runs      for select to authenticated using (is_project_member(project_id));
create policy checklist_answers_read   on checklist_answers   for select to authenticated
  using (exists (select 1 from checklist_runs r where r.id = checklist_answers.run_id and is_project_member(r.project_id)));
