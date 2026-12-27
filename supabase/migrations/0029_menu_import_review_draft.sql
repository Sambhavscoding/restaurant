-- Persist admin menu import review edits (edited and removed rows) as a draft on the job.
-- Numbered 0029 because 0028_fix_function_search_path_and_rls_auto_enable.sql already exists.
-- Tenant isolation (RLS) is already enabled and forced on menu_import_jobs.

ALTER TABLE menu_import_jobs
  ADD COLUMN IF NOT EXISTS review_draft_items jsonb,
  ADD COLUMN IF NOT EXISTS review_draft_updated_at timestamptz;
