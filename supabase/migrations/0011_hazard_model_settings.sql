-- AI models panel (Setup > AI models): which hazard models check new photos, per project.
-- No row = the model's default (apps/web/lib/hazards/catalog.ts).
create table hazard_model_settings (
  project_id uuid not null references projects (id) on delete cascade,
  model_key  text not null,
  enabled    boolean not null,
  updated_by uuid references profiles (id),
  updated_at timestamptz not null default now(),
  primary key (project_id, model_key)
);

-- When a worker (for example on the DGX Spark) last asked for photos for a model.
create table hazard_workers (
  model         text not null,
  model_version text not null,
  last_seen_at  timestamptz not null default now(),
  primary key (model, model_version)
);

-- Read and written by the backend only (service role); no policies on purpose.
alter table hazard_model_settings enable row level security;
alter table hazard_workers enable row level security;
