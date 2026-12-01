-- Checklists for a room or area (scope "location"), not only for one asset.
-- One open run of a checklist per asset, or per room when there is no asset.
drop index checklist_runs_one_open_idx;
create unique index checklist_runs_one_open_idx
  on checklist_runs (template_id, coalesce(asset_id, location_id)) where status = 'in_progress';
