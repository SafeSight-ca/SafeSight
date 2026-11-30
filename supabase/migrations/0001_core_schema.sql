-- SafeSight core schema (build phase 1).
--
-- Rules this file enforces in the database, not in app code:
--   * History is append-only.
--   * Records are never deleted. Evidence is never deleted or changed
--     (only its transcript may be filled in once).
--   * Every record insert/update writes History automatically, including
--     status changes and relinks (the old link is kept in History).
--   * Row-level security is ON. Signed-in users can only READ rows of
--     projects they belong to. All WRITES go through the backend API,
--     which uses the service role (it bypasses RLS) and checks roles itself.
--
-- The backend sets the acting user inside each transaction so History is
-- attributed correctly:
--     select set_config('app.current_user_id', '<user uuid>', true);
--
-- work_status is plain text on purpose. The allowed values and transitions
-- belong to each workflow (config/workflows/*.json), not to this schema.

create extension if not exists vector;

-- ---------------------------------------------------------------- types
create type user_role       as enum ('worker', 'reviewer', 'assignee', 'admin');
create type location_kind   as enum ('building', 'level', 'room', 'area');
create type document_status as enum ('current', 'superseded');
create type evidence_kind   as enum ('photo', 'voice_note', 'reading', 'clip');
create type sync_status     as enum ('saved_on_device', 'queued', 'synced', 'failed');
create type record_origin   as enum ('crew_identified', 'ai_suggested_crew_accepted', 'ai_suggested_pending');
create type location_source as enum ('voice_confirmed', 'qr_scanned', 'camera_suggested_confirmed', 'reviewer_corrected');

-- ------------------------------------------------------- people, projects
create table profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

create table projects (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  -- camera_enabled: admin switch. retention_days: null = keep forever.
  settings   jsonb not null default '{"camera_enabled": true, "retention_days": null}',
  created_at timestamptz not null default now()
);

create table project_members (
  project_id uuid not null references projects (id),
  user_id    uuid not null references profiles (id),
  role       user_role not null,
  primary key (project_id, user_id)
);

-- ------------------------------------------------- locations and assets
create table locations (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects (id),
  parent_id  uuid references locations (id),
  kind       location_kind not null,
  name       text not null,
  qr_code    text,
  created_at timestamptz not null default now(),
  unique (project_id, qr_code),
  check (parent_id is null or parent_id <> id)
);
create index locations_parent_idx on locations (parent_id);

create table assets (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects (id),
  location_id uuid not null references locations (id),
  tag         text not null,           -- for example D214A
  type        text not null,           -- door, panel, equipment ...
  qr_code     text,
  created_at  timestamptz not null default now(),
  unique (project_id, tag),
  unique (project_id, qr_code)
);
create index assets_location_idx on assets (location_id);

-- ------------------------------------------------------------ documents
create table documents (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects (id),
  title       text not null,
  doc_type    text not null default 'other',   -- hardware_schedule, drawing, manual ...
  revision    text not null,
  status      document_status not null default 'current',
  file_ref    text,
  uploaded_at timestamptz not null default now()
);
-- Only one current revision per document title.
create unique index documents_one_current_idx on documents (project_id, title) where status = 'current';

-- Search chunks. Answers may only use chunks whose document is 'current'.
-- vector(1536) matches common embedding models; change it before the first
-- embedding run if you choose a model with another size.
create table document_chunks (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents (id) on delete cascade,
  revision    text not null,                    -- copied from the document
  location_id uuid references locations (id),
  asset_id    uuid references assets (id),
  content     text not null,
  embedding   vector(1536),
  tsv         tsvector generated always as (to_tsvector('english', content)) stored
);
create index document_chunks_tsv_idx on document_chunks using gin (tsv);
create index document_chunks_doc_idx on document_chunks (document_id);

-- ------------------------------------------------- workflow definitions
-- One row per workflow version. A record pins the version it followed.
-- Rows come from config/workflows/*.json (see scripts/workflows-to-sql.mjs).
create table workflow_definitions (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references projects (id),
  workflow_type text not null,
  version       int  not null,
  definition    jsonb not null,
  created_at    timestamptz not null default now(),
  unique (project_id, workflow_type, version)
);

-- --------------------------------------------------------------- records
create table records (
  id                     uuid primary key default gen_random_uuid(),
  client_id              uuid not null unique default gen_random_uuid(), -- idempotency key (offline sync)
  project_id             uuid not null references projects (id),
  type                   text not null,                                   -- workflow type
  workflow_definition_id uuid references workflow_definitions (id),
  location_id            uuid not null references locations (id),
  asset_id               uuid references assets (id),
  work_status            text not null default 'draft',
  sync_status            sync_status not null default 'synced',
  origin                 record_origin not null,
  location_source        location_source not null,
  title                  text,
  description            text,
  fields                 jsonb not null default '{}',
  created_by             uuid references profiles (id),
  captured_at            timestamptz not null default now(),  -- when the worker captured it
  received_at            timestamptz not null default now(),  -- when the backend got it
  updated_at             timestamptz not null default now()
);
create index records_project_status_idx on records (project_id, work_status);
create index records_asset_idx          on records (asset_id);
create index records_location_idx       on records (location_id);

-- -------------------------------------------------------------- evidence
-- Evidence can exist before any record (capture first, ask later), so it
-- carries its own capture context and is linked to records separately.
create table evidence (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null unique default gen_random_uuid(),
  project_id         uuid not null references projects (id),
  kind               evidence_kind not null,
  file_ref           text,                    -- path in file storage
  content_type       text,
  transcript         text,                    -- may be filled in once, after capture
  transcript_model   text,
  reading            jsonb,                   -- for kind = 'reading'
  source_document_id uuid references documents (id),
  location_id        uuid references locations (id),  -- context at capture time
  asset_id           uuid references assets (id),
  supersedes_id      uuid references evidence (id),   -- a correction is a new item
  captured_by        uuid references profiles (id),
  captured_at        timestamptz not null default now(),
  received_at        timestamptz not null default now(),
  metadata           jsonb not null default '{}',
  check (file_ref is not null or transcript is not null or reading is not null)
);
create index evidence_location_idx on evidence (location_id);
create index evidence_asset_idx    on evidence (asset_id);

-- Which evidence belongs to which record. Relinking = unlink + new link;
-- both are logged in History.
create table record_evidence (
  record_id   uuid not null references records (id),
  evidence_id uuid not null references evidence (id),
  purpose     text not null default 'supporting'
              check (purpose in ('original', 'repair', 'requested_view', 'supporting')),
  linked_by   uuid references profiles (id),
  linked_at   timestamptz not null default now(),
  unlinked_by uuid references profiles (id),
  unlinked_at timestamptz,
  primary key (record_id, evidence_id)
);

-- ---------------------------------------------- actions, photo requests
create table actions (
  id           uuid primary key default gen_random_uuid(),
  record_id    uuid not null references records (id),
  owner_id     uuid not null references profiles (id),
  instruction  text,
  due_date     date,
  status       text not null default 'open' check (status in ('open', 'completed', 'cancelled')),
  created_by   uuid references profiles (id),
  created_at   timestamptz not null default now(),
  completed_at timestamptz,
  updated_at   timestamptz not null default now()
);
create index actions_owner_idx on actions (owner_id, status);

-- "Send me a clearer photo of the door head": shown on the worker's display.
create table evidence_requests (
  id                    uuid primary key default gen_random_uuid(),
  record_id             uuid not null references records (id),
  requested_by          uuid references profiles (id),
  assigned_to           uuid references profiles (id),
  instruction           text not null,
  status                text not null default 'pending' check (status in ('pending', 'fulfilled', 'cancelled')),
  fulfilled_evidence_id uuid references evidence (id),
  created_at            timestamptz not null default now()
);
create index evidence_requests_assignee_idx on evidence_requests (assigned_to, status);

-- ----------------------------------------------------------------- history
create table history (
  id         bigint generated always as identity primary key,
  record_id  uuid not null references records (id),
  event      text not null,
  actor_type text not null default 'user' check (actor_type in ('user', 'ai', 'system')),
  by_user    uuid references profiles (id),
  at         timestamptz not null default now(),
  details    jsonb not null default '{}'
);
create index history_record_idx on history (record_id, at);

-- ---------------------------------------------------------------- triggers
create function current_actor() returns uuid
language sql stable as $$
  select nullif(current_setting('app.current_user_id', true), '')::uuid
$$;

create function forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% is append-only: % is not allowed', tg_table_name, tg_op;
end $$;

create trigger history_append_only
  before update or delete on history
  for each row execute function forbid_mutation();

create trigger records_never_deleted
  before delete on records
  for each row execute function forbid_mutation();

create trigger evidence_never_deleted
  before delete on evidence
  for each row execute function forbid_mutation();

create trigger record_evidence_never_deleted
  before delete on record_evidence
  for each row execute function forbid_mutation();

-- Evidence is frozen. The only allowed change is filling in the transcript
-- (and its model name) once, when it was empty.
create function evidence_guard() returns trigger
language plpgsql as $$
begin
  if old.transcript is not null
     or (to_jsonb(new) - 'transcript' - 'transcript_model')
        is distinct from (to_jsonb(old) - 'transcript' - 'transcript_model') then
    raise exception 'evidence is immutable: add a new evidence item instead';
  end if;
  return new;
end $$;

create trigger evidence_immutable
  before update on evidence
  for each row execute function evidence_guard();

create function touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger records_touch  before update on records for each row execute function touch_updated_at();
create trigger actions_touch  before update on actions for each row execute function touch_updated_at();

-- Automatic History for records.
create function log_record_changes() returns trigger
language plpgsql as $$
declare
  actor uuid := current_actor();
  who   text := case when current_actor() is null then 'system' else 'user' end;
begin
  if tg_op = 'INSERT' then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.id, 'record_created', who, actor,
            jsonb_build_object('work_status', new.work_status, 'origin', new.origin,
                               'location_id', new.location_id, 'asset_id', new.asset_id,
                               'location_source', new.location_source));
    return new;
  end if;

  if new.work_status is distinct from old.work_status then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.id, 'status_changed', who, actor,
            jsonb_build_object('from', old.work_status, 'to', new.work_status));
  end if;
  if new.asset_id is distinct from old.asset_id then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.id, 'asset_relinked', who, actor,
            jsonb_build_object('from', old.asset_id, 'to', new.asset_id));
  end if;
  if new.location_id is distinct from old.location_id then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.id, 'location_relinked', who, actor,
            jsonb_build_object('from', old.location_id, 'to', new.location_id,
                               'source', new.location_source));
  end if;
  if new.origin is distinct from old.origin then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.id, 'origin_changed', who, actor,
            jsonb_build_object('from', old.origin, 'to', new.origin));
  end if;
  if (new.title, new.description, new.fields) is distinct from (old.title, old.description, old.fields) then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.id, 'fields_edited', who, actor,
            jsonb_build_object('before', jsonb_build_object('title', old.title, 'description', old.description, 'fields', old.fields),
                               'after',  jsonb_build_object('title', new.title, 'description', new.description, 'fields', new.fields)));
  end if;
  return new;
end $$;

create trigger records_history
  after insert or update on records
  for each row execute function log_record_changes();

-- History for evidence links and unlinks.
create function log_link_changes() returns trigger
language plpgsql as $$
declare
  actor uuid := current_actor();
  who   text := case when current_actor() is null then 'system' else 'user' end;
begin
  if tg_op = 'INSERT' then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.record_id, 'evidence_linked', who, actor,
            jsonb_build_object('evidence_id', new.evidence_id, 'purpose', new.purpose));
  elsif new.unlinked_at is not null and old.unlinked_at is null then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.record_id, 'evidence_unlinked', who, actor,
            jsonb_build_object('evidence_id', new.evidence_id));
  end if;
  return new;
end $$;

create trigger record_evidence_history
  after insert or update on record_evidence
  for each row execute function log_link_changes();

-- ------------------------------------------------- row-level security
create function is_project_member(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from project_members where project_id = pid and user_id = auth.uid())
$$;

alter table profiles             enable row level security;
alter table projects             enable row level security;
alter table project_members      enable row level security;
alter table locations            enable row level security;
alter table assets               enable row level security;
alter table documents            enable row level security;
alter table document_chunks      enable row level security;
alter table workflow_definitions enable row level security;
alter table records              enable row level security;
alter table evidence             enable row level security;
alter table record_evidence      enable row level security;
alter table actions              enable row level security;
alter table evidence_requests    enable row level security;
alter table history              enable row level security;

-- Read-only policies for signed-in users. There are no insert/update/delete
-- policies on purpose: writes are done by the backend with the service role.
-- Phase 1 TODO: narrow what the 'assignee' role can read (own actions only).
create policy profiles_read on profiles for select to authenticated
  using (id = auth.uid() or exists (
    select 1 from project_members me join project_members other using (project_id)
    where me.user_id = auth.uid() and other.user_id = profiles.id));

create policy projects_read             on projects             for select to authenticated using (is_project_member(id));
create policy project_members_read      on project_members      for select to authenticated using (is_project_member(project_id));
create policy locations_read            on locations            for select to authenticated using (is_project_member(project_id));
create policy assets_read               on assets               for select to authenticated using (is_project_member(project_id));
create policy documents_read            on documents            for select to authenticated using (is_project_member(project_id));
create policy workflow_definitions_read on workflow_definitions for select to authenticated using (is_project_member(project_id));
create policy records_read              on records              for select to authenticated using (is_project_member(project_id));
create policy evidence_read             on evidence             for select to authenticated using (is_project_member(project_id));

create policy document_chunks_read on document_chunks for select to authenticated
  using (exists (select 1 from documents d where d.id = document_chunks.document_id and is_project_member(d.project_id)));
create policy record_evidence_read on record_evidence for select to authenticated
  using (exists (select 1 from records r where r.id = record_evidence.record_id and is_project_member(r.project_id)));
create policy actions_read on actions for select to authenticated
  using (exists (select 1 from records r where r.id = actions.record_id and is_project_member(r.project_id)));
create policy evidence_requests_read on evidence_requests for select to authenticated
  using (exists (select 1 from records r where r.id = evidence_requests.record_id and is_project_member(r.project_id)));
create policy history_read on history for select to authenticated
  using (exists (select 1 from records r where r.id = history.record_id and is_project_member(r.project_id)));
