-- 0018_merge_otp_challenges.sql
-- Merge staff_otp_challenges and loyalty_otp_challenges into otp_challenges.

BEGIN;

CREATE TABLE IF NOT EXISTS otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  purpose text NOT NULL CHECK (purpose IN ('staff_login', 'loyalty_enroll', 'loyalty_access')),
  staff_id uuid NULL,
  primary_diner_id uuid NULL,
  bill_id uuid NULL,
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
  CHECK (
    (purpose = 'staff_login' AND staff_id IS NOT NULL AND primary_diner_id IS NULL)
    OR (purpose IN ('loyalty_enroll', 'loyalty_access') AND primary_diner_id IS NOT NULL AND staff_id IS NULL)
  ),
  FOREIGN KEY (restaurant_id, staff_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_otp_challenges_staff_lookup
  ON otp_challenges (restaurant_id, staff_id, created_at DESC)
  WHERE staff_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_otp_challenges_diner_lookup
  ON otp_challenges (restaurant_id, primary_diner_id, created_at DESC)
  WHERE primary_diner_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_otp_challenges_rate_ip
  ON otp_challenges (ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_otp_challenges_rate_device
  ON otp_challenges (device_hash, created_at DESC);

ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE otp_challenges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON otp_challenges;
CREATE POLICY tenant_isolation ON otp_challenges
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON otp_challenges TO app_api_user;

INSERT INTO otp_challenges (
  id,
  restaurant_id,
  purpose,
  staff_id,
  primary_diner_id,
  bill_id,
  email_normalized,
  code_hmac,
  wrong_attempts,
  expires_at,
  consumed_at,
  invalidated_at,
  ip_hash,
  device_hash,
  created_at
)
SELECT
  id,
  restaurant_id,
  'staff_login',
  staff_id,
  NULL,
  NULL,
  email_normalized,
  code_hmac,
  wrong_attempts,
  expires_at,
  consumed_at,
  invalidated_at,
  ip_hash,
  device_hash,
  created_at
FROM staff_otp_challenges
ON CONFLICT (id) DO NOTHING;

INSERT INTO otp_challenges (
  id,
  restaurant_id,
  purpose,
  staff_id,
  primary_diner_id,
  bill_id,
  email_normalized,
  code_hmac,
  wrong_attempts,
  expires_at,
  consumed_at,
  invalidated_at,
  ip_hash,
  device_hash,
  created_at
)
SELECT
  id,
  restaurant_id,
  CASE WHEN purpose = 'enroll' THEN 'loyalty_enroll' ELSE 'loyalty_access' END,
  NULL,
  primary_diner_id,
  bill_id,
  email_normalized,
  code_hmac,
  wrong_attempts,
  expires_at,
  consumed_at,
  NULL,
  'migrated',
  'migrated',
  created_at
FROM loyalty_otp_challenges
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS tenant_isolation ON staff_otp_challenges;
REVOKE ALL ON TABLE staff_otp_challenges FROM app_api_user;
DROP TABLE IF EXISTS staff_otp_challenges;

DROP POLICY IF EXISTS tenant_isolation ON loyalty_otp_challenges;
REVOKE ALL ON TABLE loyalty_otp_challenges FROM app_api_user;
DROP TABLE IF EXISTS loyalty_otp_challenges;

COMMIT;
