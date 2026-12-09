-- RO-08: Single-use WebSocket tickets, atomic consumption, batched session re-checks, and cleanup.

CREATE TABLE IF NOT EXISTS ws_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  actor_type text NOT NULL CHECK (actor_type IN ('staff', 'guest')),
  role text NOT NULL CHECK (role IN ('admin', 'waiter', 'kitchen', 'guest')),
  staff_id uuid,
  staff_session_id uuid,
  table_session_id uuid,
  table_id uuid,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, staff_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, staff_session_id) REFERENCES staff_sessions(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ws_tickets_expires_at
  ON ws_tickets (expires_at);

CREATE INDEX IF NOT EXISTS idx_ws_tickets_used_at
  ON ws_tickets (used_at)
  WHERE used_at IS NOT NULL;

ALTER TABLE ws_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ws_tickets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON ws_tickets;
CREATE POLICY tenant_isolation ON ws_tickets
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON ws_tickets TO app_api_user;

-- Atomically consume a single-use WS ticket and verify the underlying session is still active.
-- Returns zero rows for unknown, expired, already-used, or revoked tickets/sessions.
CREATE OR REPLACE FUNCTION app.consume_ws_ticket(
  p_token_hash text
)
RETURNS TABLE (
  actor_type text,
  restaurant_id uuid,
  role text,
  staff_id uuid,
  staff_session_id uuid,
  table_session_id uuid,
  table_id uuid,
  session_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
DECLARE
  v_ticket public.ws_tickets%ROWTYPE;
  v_staff_expires_at timestamptz;
  v_table_id uuid;
BEGIN
  UPDATE public.ws_tickets wt
  SET used_at = pg_catalog.now()
  WHERE wt.token_hash = p_token_hash
    AND wt.used_at IS NULL
    AND wt.expires_at > pg_catalog.now()
  RETURNING * INTO v_ticket;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_ticket.actor_type = 'staff' THEN
    SELECT ss.expires_at
    INTO v_staff_expires_at
    FROM public.staff_sessions ss
    JOIN public.staff_memberships sm
      ON sm.restaurant_id = ss.restaurant_id
     AND sm.id = ss.staff_id
    WHERE ss.id = v_ticket.staff_session_id
      AND ss.restaurant_id = v_ticket.restaurant_id
      AND ss.revoked_at IS NULL
      AND ss.expires_at > pg_catalog.now()
      AND sm.is_active = true
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN;
    END IF;

    RETURN QUERY
    SELECT
      v_ticket.actor_type,
      v_ticket.restaurant_id,
      v_ticket.role,
      v_ticket.staff_id,
      v_ticket.staff_session_id,
      NULL::uuid,
      NULL::uuid,
      v_staff_expires_at;
    RETURN;
  END IF;

  IF v_ticket.actor_type = 'guest' THEN
    SELECT ts.table_id
    INTO v_table_id
    FROM public.table_sessions ts
    WHERE ts.id = v_ticket.table_session_id
      AND ts.restaurant_id = v_ticket.restaurant_id
      AND ts.status = 'active'
      AND ts.controller_revoked_at IS NULL
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN;
    END IF;

    RETURN QUERY
    SELECT
      v_ticket.actor_type,
      v_ticket.restaurant_id,
      v_ticket.role,
      NULL::uuid,
      NULL::uuid,
      v_ticket.table_session_id,
      v_table_id,
      NULL::timestamptz;
    RETURN;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.consume_ws_ticket(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.consume_ws_ticket(text) TO app_api_user;

-- Batched 5-minute session re-check across all connected sockets.
CREATE OR REPLACE FUNCTION app.check_active_ws_sessions(
  p_staff_session_ids uuid[],
  p_table_session_ids uuid[]
)
RETURNS TABLE (
  session_kind text,
  session_id uuid,
  is_active boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT
    'staff'::text AS session_kind,
    req.id AS session_id,
    EXISTS (
      SELECT 1
      FROM public.staff_sessions ss
      JOIN public.staff_memberships sm
        ON sm.restaurant_id = ss.restaurant_id
       AND sm.id = ss.staff_id
      WHERE ss.id = req.id
        AND ss.revoked_at IS NULL
        AND ss.expires_at > pg_catalog.now()
        AND sm.is_active = true
    ) AS is_active
  FROM pg_catalog.unnest(COALESCE(p_staff_session_ids, ARRAY[]::uuid[])) AS req(id)

  UNION ALL

  SELECT
    'guest'::text AS session_kind,
    req.id AS session_id,
    EXISTS (
      SELECT 1
      FROM public.table_sessions ts
      WHERE ts.id = req.id
        AND ts.status = 'active'
        AND ts.controller_revoked_at IS NULL
    ) AS is_active
  FROM pg_catalog.unnest(COALESCE(p_table_session_ids, ARRAY[]::uuid[])) AS req(id);
$$;

REVOKE ALL ON FUNCTION app.check_active_ws_sessions(uuid[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_active_ws_sessions(uuid[], uuid[]) TO app_api_user;

-- Periodic cleanup of expired/used WebSocket tickets.
CREATE OR REPLACE FUNCTION app.cleanup_expired_ws_tickets()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.ws_tickets
  WHERE expires_at < pg_catalog.now() - interval '5 minutes'
     OR (used_at IS NOT NULL AND used_at < pg_catalog.now() - interval '5 minutes');
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION app.cleanup_expired_ws_tickets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cleanup_expired_ws_tickets() TO app_api_user;
