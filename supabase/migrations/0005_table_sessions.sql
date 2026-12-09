-- RO-05: Table sessions, QR join, 4-digit code uniqueness, attempt lockouts, and guest lookups.

ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS primary_diner_id uuid,
  ADD COLUMN IF NOT EXISTS join_locked_at timestamptz,
  ADD COLUMN IF NOT EXISTS join_alert_acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS join_alert_acknowledged_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'table_sessions_primary_diner_fkey'
  ) THEN
    ALTER TABLE table_sessions
      ADD CONSTRAINT table_sessions_primary_diner_fkey
      FOREIGN KEY (restaurant_id, primary_diner_id)
      REFERENCES primary_diners(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'table_sessions_alert_ack_by_fkey'
  ) THEN
    ALTER TABLE table_sessions
      ADD CONSTRAINT table_sessions_alert_ack_by_fkey
      FOREIGN KEY (restaurant_id, join_alert_acknowledged_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;
END
$$;

-- At most one active session per table, and at most one active session per 4-digit code per restaurant.
CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_table
  ON table_sessions (restaurant_id, table_id)
  WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_code
  ON table_sessions (restaurant_id, join_code)
  WHERE status = 'active' AND join_code IS NOT NULL;

-- Wrong join attempts (stores hashed device/IP only; never stores entered codes).
CREATE TABLE IF NOT EXISTS table_join_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  device_hash text NOT NULL,
  ip_hash text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_table_join_attempts_lookup
  ON table_join_attempts (restaurant_id, table_session_id, attempted_at DESC);

ALTER TABLE table_join_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE table_join_attempts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON table_join_attempts;
CREATE POLICY tenant_isolation ON table_join_attempts
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON table_join_attempts TO app_api_user;

-- Narrow SECURITY DEFINER lookup for QR token before entering tenant transaction
CREATE OR REPLACE FUNCTION app.lookup_table_by_qr_token(
  p_qr_token text
)
RETURNS TABLE (
  restaurant_id uuid,
  restaurant_name text,
  restaurant_slug text,
  table_id uuid,
  table_number text,
  table_status text,
  table_is_active boolean,
  active_session_id uuid,
  has_primary_diner boolean,
  join_locked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    t.restaurant_id,
    r.name AS restaurant_name,
    r.slug AS restaurant_slug,
    t.id AS table_id,
    t.table_number,
    t.status AS table_status,
    t.is_active AS table_is_active,
    ts.id AS active_session_id,
    (ts.primary_diner_id IS NOT NULL) AS has_primary_diner,
    ts.join_locked_at
  FROM tables t
  JOIN restaurants r ON r.id = t.restaurant_id
  LEFT JOIN table_sessions ts
    ON ts.restaurant_id = t.restaurant_id
   AND ts.table_id = t.id
   AND ts.status = 'active'
  WHERE t.qr_token = trim(p_qr_token)
    AND r.is_active = true
  LIMIT 1;
$$;

-- Narrow SECURITY DEFINER lookup for guest session cookie token hash
CREATE OR REPLACE FUNCTION app.lookup_guest_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  cart_member_id uuid,
  restaurant_id uuid,
  table_session_id uuid,
  table_id uuid,
  table_number text,
  session_status text,
  is_primary boolean,
  primary_diner_id uuid,
  disconnected_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    cm.id AS cart_member_id,
    cm.restaurant_id,
    cm.table_session_id,
    ts.table_id,
    t.table_number,
    ts.status AS session_status,
    cm.is_primary,
    cm.primary_diner_id,
    cm.disconnected_at
  FROM cart_members cm
  JOIN table_sessions ts
    ON ts.restaurant_id = cm.restaurant_id
   AND ts.id = cm.table_session_id
  JOIN tables t
    ON t.restaurant_id = ts.restaurant_id
   AND t.id = ts.table_id
  WHERE cm.guest_token_hash = p_token_hash
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.lookup_table_by_qr_token(text) TO app_api_user;
GRANT EXECUTE ON FUNCTION app.lookup_guest_session_by_token_hash(text) TO app_api_user;
