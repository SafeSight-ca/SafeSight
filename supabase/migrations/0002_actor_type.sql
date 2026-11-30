-- Phase 1: record WHO made a change (user or AI agent) in History.
-- The backend sets, inside each transaction:
--     select set_config('app.current_user_id', '<user uuid>', true);
--     select set_config('app.actor_type', 'user' | 'ai', true);
-- An agent acts on behalf of a signed-in user, so by_user is that user and
-- actor_type = 'ai' marks that the AI did it (design rule 4).

create or replace function current_actor_type() returns text
language sql stable as $$
  select case
    when nullif(current_setting('app.current_user_id', true), '') is null then 'system'
    when current_setting('app.actor_type', true) = 'ai' then 'ai'
    else 'user'
  end
$$;

create or replace function log_record_changes() returns trigger
language plpgsql as $$
declare
  actor uuid := current_actor();
  who   text := current_actor_type();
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

create or replace function log_link_changes() returns trigger
language plpgsql as $$
declare
  actor uuid := current_actor();
  who   text := current_actor_type();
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

-- Actions and photo requests also leave a trail on their record.
create function log_action_changes() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.record_id, 'action_assigned', current_actor_type(), current_actor(),
            jsonb_build_object('action_id', new.id, 'owner_id', new.owner_id, 'due_date', new.due_date));
  elsif new.status is distinct from old.status then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.record_id, 'action_' || new.status, current_actor_type(), current_actor(),
            jsonb_build_object('action_id', new.id, 'from', old.status, 'to', new.status));
  end if;
  return new;
end $$;

create trigger actions_history
  after insert or update on actions
  for each row execute function log_action_changes();

create function log_request_changes() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.record_id, 'evidence_requested', current_actor_type(), current_actor(),
            jsonb_build_object('request_id', new.id, 'assigned_to', new.assigned_to, 'instruction', new.instruction));
  elsif new.status is distinct from old.status then
    insert into history (record_id, event, actor_type, by_user, details)
    values (new.record_id, 'evidence_request_' || new.status, current_actor_type(), current_actor(),
            jsonb_build_object('request_id', new.id, 'evidence_id', new.fulfilled_evidence_id));
  end if;
  return new;
end $$;

create trigger evidence_requests_history
  after insert or update on evidence_requests
  for each row execute function log_request_changes();

-- Decisions (approve, dismiss, accept ...) need their reason and inputs in
-- History. The backend writes them with this helper, in the same transaction.
create function log_decision(p_record uuid, p_event text, p_details jsonb) returns void
language sql as $$
  insert into history (record_id, event, actor_type, by_user, details)
  values (p_record, p_event, current_actor_type(), current_actor(), coalesce(p_details, '{}'::jsonb));
$$;
