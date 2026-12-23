-- Offline and sync (phase 7). A capture made with no signal (in the app, or a glasses
-- photo or video imported later) is saved on the phone and sent when the signal is back.
-- Its photo and voice note are normal evidence; this row ties them together until Safi
-- (with the worker) or a supervisor makes a record from them.
-- Filed = its evidence is on a record (worked out, not stored). Dismissed = set here.
create table offline_captures (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null unique,                 -- made on the phone: a retry never makes a second row
  project_id        uuid not null references projects (id) on delete cascade,
  user_id           uuid not null references profiles (id),
  photo_evidence_id uuid references evidence (id),
  voice_evidence_id uuid references evidence (id),
  captured_at       timestamptz not null,                 -- when it was taken, not when it arrived
  location_id       uuid references locations (id),       -- chosen on the phone at the time (QR scan or list), if any
  asset_id          uuid references assets (id),
  location_source   location_source,
  source            text not null default 'app' check (source in ('app', 'import')),
  dismissed_at      timestamptz,
  dismissed_by      uuid references profiles (id),
  dismiss_reason    text,
  created_at        timestamptz not null default now(),
  check (photo_evidence_id is not null or voice_evidence_id is not null)
);
create index offline_captures_user_idx on offline_captures (project_id, user_id, captured_at);

alter table offline_captures enable row level security;
create policy offline_captures_read on offline_captures for select to authenticated using (is_project_member(project_id));
