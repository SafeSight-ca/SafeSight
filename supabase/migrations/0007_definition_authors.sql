-- Workflows and checklists can be changed in the dashboard (phase 9). Each save is a
-- new version; who saved it and why is kept. Rows from config files have no author.
alter table workflow_definitions add column created_by uuid references profiles (id), add column note text;
alter table checklist_templates  add column created_by uuid references profiles (id), add column note text;
