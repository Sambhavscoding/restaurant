-- RO-10: Payment attempt metadata and hardened SECURITY DEFINER webhook lookup.

ALTER TABLE payment_attempts
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'test_simulator',
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_reason text;

CREATE INDEX IF NOT EXISTS idx_payment_attempts_provider_id
  ON payment_attempts (provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.lookup_payment_attempt_by_provider_id(
  p_provider_payment_id text
)
RETURNS TABLE (
  attempt_id uuid,
  restaurant_id uuid,
  bill_id uuid,
  amount_paise integer,
  status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT
    pa.id AS attempt_id,
    pa.restaurant_id,
    pa.bill_id,
    pa.amount_paise,
    pa.status
  FROM public.payment_attempts pa
  WHERE pa.provider_payment_id = p_provider_payment_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app.lookup_payment_attempt_by_provider_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_payment_attempt_by_provider_id(text) TO app_api_user;
