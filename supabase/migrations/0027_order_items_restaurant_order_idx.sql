-- Add composite index for tenant-scoped batched order_items lookups
-- (e.g. WHERE restaurant_id = $1 AND order_id = ANY($2::uuid[])).
CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_order
  ON order_items (restaurant_id, order_id);
