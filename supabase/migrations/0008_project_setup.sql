-- Project setup in the dashboard (phase 10): new projects, people with an email,
-- assets of any kind with a short description, and who created a project.
alter table profiles add column email text;
create unique index profiles_email_idx on profiles (lower(email)) where email is not null;

alter table projects add column created_by uuid references profiles (id);

alter table assets add column description text;
create index if not exists locations_project_idx on locations (project_id, kind);
