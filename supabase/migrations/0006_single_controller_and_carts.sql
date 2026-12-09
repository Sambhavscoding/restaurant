-- RO-05 single-controller delta & RO-06 controller-owned table cart + configurable GST.
-- Note: `cart_members` (from 0002) is DEPRECATED and unused from RO-05/RO-06 onward;
-- it will be dropped in a later cleanup migration after RO-06 tests pass.

-- 1. Configurable outlet GST (basis points: 0 = 0%, 500 = 5% prototype default)
ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS gst_rate_bps integer NOT NULL DEFAULT 500
  CHECK (gst_rate_bps >= 0 AND gst_rate_bps <= 2800);

-- 2. Single-controller columns on table_sessions
ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS controller_token_hash text,
  ADD COLUMN IF NOT EXISTS controller_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS controller_revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS control_claim_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_table_sessions_controller_token_hash
  ON table_sessions (controller_token_hash)
  WHERE controller_token_hash IS NOT NULL;

-- Update SECURITY DEFINER lookup functions for single-controller model
DROP FUNCTION IF EXISTS app.lookup_table_by_qr_token(text);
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
  has_controller boolean,
  control_claim_expires_at timestamptz,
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
    (ts.controller_token_hash IS NOT NULL AND ts.controller_revoked_at IS NULL) AS has_controller,
    ts.control_claim_expires_at,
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

DROP FUNCTION IF EXISTS app.lookup_guest_session_by_token_hash(text);
CREATE OR REPLACE FUNCTION app.lookup_guest_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  restaurant_id uuid,
  table_session_id uuid,
  table_id uuid,
  table_number text,
  session_status text,
  primary_diner_id uuid,
  controller_revoked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    ts.restaurant_id,
    ts.id AS table_session_id,
    ts.table_id,
    t.table_number,
    ts.status AS session_status,
    ts.primary_diner_id,
    ts.controller_revoked_at
  FROM table_sessions ts
  JOIN tables t
    ON t.restaurant_id = ts.restaurant_id
   AND t.id = ts.table_id
  WHERE ts.controller_token_hash = p_token_hash
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.lookup_table_by_qr_token(text) TO app_api_user;
GRANT EXECUTE ON FUNCTION app.lookup_guest_session_by_token_hash(text) TO app_api_user;

-- 3. Shared carts, cart items, proposals, and order snapshots (RO-06)
CREATE UNIQUE INDEX IF NOT EXISTS uq_shared_carts_open_session
  ON shared_carts (restaurant_id, table_session_id)
  WHERE status = 'open';

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_cart_id
  ON orders (restaurant_id, cart_id)
  WHERE cart_id IS NOT NULL;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS subtotal_paise integer NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  ADD COLUMN IF NOT EXISTS tax_paise integer NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  ADD COLUMN IF NOT EXISTS total_paise integer NOT NULL DEFAULT 0 CHECK (total_paise >= 0);

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS gst_rate_bps integer NOT NULL DEFAULT 500 CHECK (gst_rate_bps >= 0 AND gst_rate_bps <= 2800);

CREATE TABLE IF NOT EXISTS shared_cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  cart_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 20),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, cart_id, menu_item_id, notes),
  FOREIGN KEY (restaurant_id, cart_id) REFERENCES shared_carts(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, menu_item_id) REFERENCES menu_items(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS cart_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  base_cart_version integer NOT NULL,
  operations jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  applied_at timestamptz,
  applied_cart_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

ALTER TABLE shared_cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_cart_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON shared_cart_items;
CREATE POLICY tenant_isolation ON shared_cart_items
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

ALTER TABLE cart_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_proposals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cart_proposals;
CREATE POLICY tenant_isolation ON cart_proposals
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON shared_cart_items, cart_proposals TO app_api_user;
