-- RO-07: Order acceptance, cancellation, temporary allergy boundaries, and 120s service-request escalation.

ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS service_escalation_seconds integer NOT NULL DEFAULT 120
  CHECK (service_escalation_seconds >= 30 AND service_escalation_seconds <= 900);

ALTER TABLE service_requests
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_by uuid,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'service_requests_ack_by_fkey'
  ) THEN
    ALTER TABLE service_requests
      ADD CONSTRAINT service_requests_ack_by_fkey
      FOREIGN KEY (restaurant_id, acknowledged_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'service_requests_resolved_by_fkey'
  ) THEN
    ALTER TABLE service_requests
      ADD CONSTRAINT service_requests_resolved_by_fkey
      FOREIGN KEY (restaurant_id, resolved_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_service_requests_due_escalation
  ON service_requests (status, escalate_at)
  WHERE status = 'open' AND acknowledged_at IS NULL AND escalated_at IS NULL;

ALTER TABLE kitchen_tickets
  ADD COLUMN IF NOT EXISTS is_updated boolean NOT NULL DEFAULT false;

-- Atomic conditional escalation sweep across restaurants (safe under concurrent sweeps/instances)
CREATE OR REPLACE FUNCTION app.sweep_due_service_escalations()
RETURNS TABLE (
  id uuid,
  restaurant_id uuid,
  table_session_id uuid,
  request_type text,
  escalate_at timestamptz,
  escalated_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  UPDATE service_requests
  SET status = 'escalated',
      escalated_at = now()
  WHERE status = 'open'
    AND acknowledged_at IS NULL
    AND escalated_at IS NULL
    AND escalate_at <= now()
  RETURNING id, restaurant_id, table_session_id, request_type, escalate_at, escalated_at;
$$;

-- 24-hour / closed-session / terminal-order allergy-declaration cleanup backstop
CREATE OR REPLACE FUNCTION app.cleanup_expired_allergy_declarations()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  WITH deleted AS (
    DELETE FROM allergy_declarations ad
    USING orders o
    LEFT JOIN table_sessions ts
      ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
    WHERE ad.restaurant_id = o.restaurant_id
      AND ad.order_id = o.id
      AND (
        o.status IN ('Served', 'Cancelled')
        OR ts.status = 'closed'
        OR o.created_at < now() - interval '24 hours'
      )
    RETURNING ad.id
  )
  SELECT COUNT(*)::int FROM deleted;
$$;

GRANT EXECUTE ON FUNCTION app.sweep_due_service_escalations() TO app_api_user;
GRANT EXECUTE ON FUNCTION app.cleanup_expired_allergy_declarations() TO app_api_user;
