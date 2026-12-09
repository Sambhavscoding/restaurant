-- RO-11: Loyalty email OTP challenges, accountless access sessions, redemption idempotency, and lookups.

CREATE TABLE IF NOT EXISTS loyalty_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  email_normalized text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('enroll', 'access')),
  bill_id uuid,
  code_hmac text NOT NULL,
  wrong_attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_loyalty_otp_lookup
  ON loyalty_otp_challenges (restaurant_id, primary_diner_id, created_at DESC);

ALTER TABLE loyalty_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_otp_challenges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON loyalty_otp_challenges;
CREATE POLICY tenant_isolation ON loyalty_otp_challenges
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON loyalty_otp_challenges TO app_api_user;

CREATE TABLE IF NOT EXISTS loyalty_access_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  loyalty_card_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES loyalty_cards(restaurant_id, id) ON DELETE CASCADE
);

ALTER TABLE loyalty_access_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_access_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON loyalty_access_sessions;
CREATE POLICY tenant_isolation ON loyalty_access_sessions
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON loyalty_access_sessions TO app_api_user;

ALTER TABLE reward_redemptions
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reward_redemptions_idempotency
  ON reward_redemptions (restaurant_id, loyalty_card_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Pre-tenant restaurant slug lookup
CREATE OR REPLACE FUNCTION app.lookup_restaurant_by_slug(
  p_slug text
)
RETURNS TABLE (
  restaurant_id uuid,
  restaurant_name text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT r.id AS restaurant_id, r.name AS restaurant_name
  FROM public.restaurants r
  WHERE r.slug = pg_catalog.btrim(p_slug)
    AND r.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app.lookup_restaurant_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_restaurant_by_slug(text) TO app_api_user;

-- Pre-tenant loyalty access session lookup
CREATE OR REPLACE FUNCTION app.lookup_loyalty_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  session_id uuid,
  restaurant_id uuid,
  primary_diner_id uuid,
  loyalty_card_id uuid,
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT
    las.id AS session_id,
    las.restaurant_id,
    las.primary_diner_id,
    las.loyalty_card_id,
    las.expires_at
  FROM public.loyalty_access_sessions las
  WHERE las.token_hash = p_token_hash
    AND las.expires_at > pg_catalog.now()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app.lookup_loyalty_session_by_token_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_loyalty_session_by_token_hash(text) TO app_api_user;
