-- RO-03: Staff OTP challenges and narrow SECURITY DEFINER pre-tenant lookup functions.

CREATE TABLE IF NOT EXISTS staff_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  staff_id uuid NOT NULL,
  email_normalized text NOT NULL,
  code_hmac text NOT NULL,
  wrong_attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  ip_hash text NOT NULL,
  device_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, staff_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_staff_otp_lookup
  ON staff_otp_challenges (restaurant_id, staff_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_staff_otp_rate_ip
  ON staff_otp_challenges (ip_hash, created_at DESC);

ALTER TABLE staff_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_otp_challenges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON staff_otp_challenges;
CREATE POLICY tenant_isolation ON staff_otp_challenges
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_otp_challenges TO app_api_user;

-- Narrow SECURITY DEFINER lookup for pre-tenant staff email login
CREATE OR REPLACE FUNCTION app.lookup_active_staff_for_login(
  p_email text,
  p_restaurant_slug text DEFAULT NULL
)
RETURNS TABLE (
  restaurant_id uuid,
  staff_id uuid,
  email text,
  display_name text,
  role text,
  is_active boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    sm.restaurant_id,
    sm.id AS staff_id,
    sm.email,
    sm.display_name,
    sm.role,
    sm.is_active
  FROM staff_memberships sm
  JOIN restaurants r ON r.id = sm.restaurant_id
  WHERE lower(sm.email) = lower(trim(p_email))
    AND r.is_active = true
    AND (p_restaurant_slug IS NULL OR r.slug = trim(p_restaurant_slug))
  LIMIT 2;
$$;

-- Narrow SECURITY DEFINER lookup for session cookie token hash
CREATE OR REPLACE FUNCTION app.lookup_staff_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  session_id uuid,
  restaurant_id uuid,
  staff_id uuid,
  email text,
  display_name text,
  role text,
  is_active boolean,
  expires_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    ss.id AS session_id,
    ss.restaurant_id,
    ss.staff_id,
    sm.email,
    sm.display_name,
    sm.role,
    sm.is_active,
    ss.expires_at,
    ss.revoked_at
  FROM staff_sessions ss
  JOIN staff_memberships sm
    ON sm.restaurant_id = ss.restaurant_id
   AND sm.id = ss.staff_id
  WHERE ss.token_hash = p_token_hash
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.lookup_active_staff_for_login(text, text) TO app_api_user;
GRANT EXECUTE ON FUNCTION app.lookup_staff_session_by_token_hash(text) TO app_api_user;
