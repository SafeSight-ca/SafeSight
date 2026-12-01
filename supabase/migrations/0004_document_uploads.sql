-- Real project documents: uploaded in the dashboard, read into search passages.
-- A new revision of the same title replaces the current one (the old one stays,
-- marked superseded, and is never searched).
alter table documents
  add column uploaded_by  uuid references profiles (id),
  add column content_type text,
  add column page_count   integer;

alter table document_chunks
  add column page integer;
