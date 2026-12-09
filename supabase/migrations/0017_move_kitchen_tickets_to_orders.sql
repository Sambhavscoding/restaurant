-- 0017_move_kitchen_tickets_to_orders.sql
-- Step 6: Consolidate kitchen_tickets onto orders and drop kitchen_tickets.

BEGIN;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS expected_ready_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_updated boolean NOT NULL DEFAULT false;

UPDATE orders o
SET
  expected_ready_at = COALESCE(o.expected_ready_at, kt.expected_ready_at),
  cancel_acknowledged_at = COALESCE(o.cancel_acknowledged_at, kt.cancel_acknowledged_at),
  is_updated = o.is_updated OR kt.is_updated
FROM kitchen_tickets kt
WHERE kt.restaurant_id = o.restaurant_id
  AND kt.order_id = o.id;

-- Orders cancelled before acceptance (no kitchen_tickets row) were never sent to the kitchen.
UPDATE orders o
SET cancel_acknowledged_at = COALESCE(o.cancel_acknowledged_at, o.updated_at, now())
WHERE o.status = 'Cancelled'
  AND o.cancel_acknowledged_at IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM kitchen_tickets kt
    WHERE kt.restaurant_id = o.restaurant_id
      AND kt.order_id = o.id
  );

CREATE INDEX IF NOT EXISTS idx_orders_kitchen_queue
  ON orders (restaurant_id, created_at, id)
  WHERE status IN ('Accepted', 'Preparing', 'Ready')
     OR (status = 'Cancelled' AND cancel_acknowledged_at IS NULL);

DROP POLICY IF EXISTS tenant_isolation ON kitchen_tickets;
REVOKE ALL ON TABLE kitchen_tickets FROM authenticated, service_role;
DROP TABLE IF EXISTS kitchen_tickets;

COMMIT;
