-- Hazard identification (plan: "SafeSight hazard identification plan", step 1).
-- The AI only suggests. A suggestion is not a record: it lives in its own table
-- until a person accepts it, so dismissed suggestions never clutter the work lists.

-- One row each time a model looks at a photo, with or without findings.
-- Rows with no findings are what lets us count misses later.
create table hazard_checks (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references projects (id) on delete cascade,
  evidence_id   uuid not null references evidence (id) on delete cascade,
  level         text not null check (level in ('fast', 'standard', 'deep')),
  model         text not null,
  model_version text not null,
  status        text not null check (status in ('done', 'failed')),
  findings      integer not null default 0,
  error         text,
  duration_ms   integer,
  requested_by  uuid references profiles (id),
  created_at    timestamptz not null default now()
);
create index hazard_checks_evidence_idx on hazard_checks (evidence_id);
create index hazard_checks_project_idx on hazard_checks (project_id, created_at desc);
-- A photo is checked once per level and model version (a failed check can be retried).
create unique index hazard_checks_once on hazard_checks (evidence_id, level, model, model_version) where status = 'done';

-- One row per finding. Status: new -> accepted (it became a record) or dismissed (with a reason).
create table hazard_suggestions (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references projects (id) on delete cascade,
  evidence_id    uuid not null references evidence (id) on delete cascade,
  check_id       uuid not null references hazard_checks (id) on delete cascade,
  hazard_type    text not null,
  risk_level     text not null check (risk_level in ('low', 'medium', 'high')),
  certainty      text not null check (certainty in ('possible', 'likely')),
  reason         text not null,
  -- Where on the photo, as fractions of its width and height: {x, y, w, h}.
  box            jsonb,
  status         text not null default 'new' check (status in ('new', 'accepted', 'dismissed')),
  decided_by     uuid references profiles (id),
  decided_at     timestamptz,
  dismiss_reason text,
  record_id      uuid references records (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index hazard_suggestions_project_idx on hazard_suggestions (project_id, status, created_at desc);
create index hazard_suggestions_evidence_idx on hazard_suggestions (evidence_id);

-- A suggestion a supervisor accepted from the dashboard list (crew-accepted already exists).
alter type record_origin add value if not exists 'ai_suggested_reviewer_accepted';

-- Watch mode (step 5): allowed per project, switched per person, every switch logged.
alter table projects add column watch_mode_allowed boolean not null default false;
alter table project_members add column watch_mode boolean not null default false;
create table watch_mode_log (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id) on delete cascade,
  user_id    uuid not null references profiles (id) on delete cascade,
  turned_on  boolean not null,
  changed_by uuid references profiles (id),
  created_at timestamptz not null default now()
);

alter table hazard_checks enable row level security;
alter table hazard_suggestions enable row level security;
alter table watch_mode_log enable row level security;
create policy hazard_checks_read on hazard_checks for select to authenticated using (is_project_member(project_id));
create policy hazard_suggestions_read on hazard_suggestions for select to authenticated using (is_project_member(project_id));
create policy watch_mode_log_read on watch_mode_log for select to authenticated using (is_project_member(project_id));
