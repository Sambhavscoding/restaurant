-- RO-13: Recovery mode state, order reconciliation checks, and table reconciliation checks.

CREATE TABLE IF NOT EXISTS recovery_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL UNIQUE REFERENCES restaurants(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT false,
  started_by uuid,
  started_at timestamptz,
  ended_by uuid,
  ended_at timestamptz,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, started_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (restaurant_id, ended_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

ALTER TABLE recovery_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_states FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON recovery_states;
CREATE POLICY tenant_isolation ON recovery_states
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_states TO app_api_user;

CREATE TABLE IF NOT EXISTS recovery_order_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  recorded_state text NOT NULL DEFAULT 'needs_check' CHECK (
    recorded_state IN ('needs_check', 'not_started', 'preparing', 'ready', 'served', 'unclear')
  ),
  fresh_allergy_checked boolean NOT NULL DEFAULT false,
  checked_by uuid,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, order_id),
  FOREIGN KEY (restaurant_id, order_id) REFERENCES orders(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, checked_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

ALTER TABLE recovery_order_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_order_checks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON recovery_order_checks;
CREATE POLICY tenant_isolation ON recovery_order_checks
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_order_checks TO app_api_user;

CREATE TABLE IF NOT EXISTS recovery_table_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_id uuid NOT NULL,
  payments_reconciled boolean NOT NULL DEFAULT false,
  codes_reconciled boolean NOT NULL DEFAULT false,
  checked_by uuid,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, table_id),
  FOREIGN KEY (restaurant_id, table_id) REFERENCES tables(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, checked_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

ALTER TABLE recovery_table_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_table_checks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON recovery_table_checks;
CREATE POLICY tenant_isolation ON recovery_table_checks
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_table_checks TO app_api_user;
