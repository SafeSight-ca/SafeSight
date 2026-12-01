-- Phase 4: the agent's working memory for one person on one project.
--
-- A voice turn is one HTTP request, so the conversation and the "active context"
-- (confirmed room, door, the record being worked on) must live between turns.
-- This is working state, not the project record: the record of what happened is
-- in records, evidence and history. A session starts fresh after a long pause.

create table agent_sessions (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references projects(id),
  user_id     uuid not null references profiles(id),
  state       jsonb not null default '{}'::jsonb,
  messages    jsonb not null default '[]'::jsonb,
  turns       integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index agent_sessions_user_idx on agent_sessions (project_id, user_id, updated_at desc);

-- Only the backend (service role) reads or writes sessions. No policies: the
-- Supabase API gives other roles nothing.
alter table agent_sessions enable row level security;
