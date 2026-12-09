-- RO-04: Restaurant setup (table soft-deactivation) & menu administration
-- (soft-deactivation, kitchen allergen verification metadata, Hinglish search aliases).

ALTER TABLE tables
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allergen_verified_by uuid,
  ADD COLUMN IF NOT EXISTS allergen_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS search_aliases text[] NOT NULL DEFAULT '{}';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'menu_items_allergen_verified_by_fkey'
  ) THEN
    ALTER TABLE menu_items
      ADD CONSTRAINT menu_items_allergen_verified_by_fkey
      FOREIGN KEY (restaurant_id, allergen_verified_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_menu_items_search_aliases
  ON menu_items USING GIN (search_aliases);

CREATE INDEX IF NOT EXISTS idx_menu_items_active_avail
  ON menu_items (restaurant_id, is_active, is_available);

CREATE INDEX IF NOT EXISTS idx_tables_active
  ON tables (restaurant_id, is_active);
