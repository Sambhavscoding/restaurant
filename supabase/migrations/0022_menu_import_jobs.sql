-- AI menu import jobs (Sarvam Document AI Parse + sarvam-105b structuring + admin review/publish)

CREATE TABLE IF NOT EXISTS menu_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  created_by_staff_id uuid,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'parsing', 'structuring', 'ready_for_review', 'published', 'failed')
  ),
  source_filename text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  file_size_bytes integer NOT NULL CHECK (file_size_bytes > 0),
  page_count integer NOT NULL DEFAULT 1 CHECK (page_count > 0 AND page_count <= 20),
  pages_used integer NOT NULL DEFAULT 0 CHECK (pages_used >= 0),
  tokens_used integer NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
  sarvam_doc_job_id text,
  parse_status text CHECK (
    parse_status IS NULL OR parse_status IN ('completed', 'partially_completed', 'failed', 'rejected')
  ),
  failed_pages jsonb NOT NULL DEFAULT '[]'::jsonb,
  parsed_markdown text,
  batches_total integer NOT NULL DEFAULT 0 CHECK (batches_total >= 0),
  batches_failed integer NOT NULL DEFAULT 0 CHECK (batches_failed >= 0),
  batch_errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  extracted_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  published_summary jsonb,
  error_message text,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, created_by_staff_id)
    REFERENCES staff_memberships(restaurant_id, id)
    ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_menu_import_jobs_rest_created
  ON menu_import_jobs (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_menu_import_jobs_rest_status_heartbeat
  ON menu_import_jobs (restaurant_id, status, heartbeat_at);

ALTER TABLE menu_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_import_jobs FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON menu_import_jobs;
CREATE POLICY tenant_isolation ON menu_import_jobs
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON menu_import_jobs TO app_api_user;
