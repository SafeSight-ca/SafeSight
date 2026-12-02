-- Alerts: tell people when something needs them (a new job, a repair to check,
-- an urgent hazard). Written in the same transaction as the change that causes
-- them; emails are sent after the change is saved.
create table alerts (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references profiles (id) on delete cascade,
  project_id   uuid not null references projects (id) on delete cascade,
  record_id    uuid references records (id) on delete cascade,
  -- new_job, sent_back, photo_request, to_check, closed, urgent
  kind         text not null,
  title        text not null,
  body         text,
  urgent       boolean not null default false,
  created_by   uuid references profiles (id),
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  -- null: in-app only. pending -> sent / failed / skipped (no address, email off or no mail service).
  email_status text check (email_status in ('pending', 'sent', 'failed', 'skipped')),
  emailed_at   timestamptz
);
create index alerts_user_idx on alerts (user_id, created_at desc);
create index alerts_email_idx on alerts (created_at) where email_status = 'pending';
-- An urgent hazard alerts each supervisor once, however often the record is edited.
create unique index alerts_urgent_once on alerts (record_id, user_id) where kind = 'urgent';

alter table alerts enable row level security;
create policy alerts_read on alerts for select to authenticated using (user_id = auth.uid());

-- Each person can turn alert emails off (Your account). In-app alerts always show.
alter table profiles add column email_alerts boolean not null default true;

-- People added before phase 10 have no email on their profile: copy it from their
-- sign-in account, so alert emails reach them too. (Test databases have no email column.)
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'auth' and table_name = 'users' and column_name = 'email') then
    update profiles p set email = lower(u.email)
      from auth.users u
     where u.id = p.id and p.email is null and u.email is not null
       and not exists (select 1 from profiles o where lower(o.email) = lower(u.email));
  end if;
end $$;
