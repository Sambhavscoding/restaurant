-- Step 2: Table-session allergy hold flag (stores only flag, timestamps, and staff actor; never allergy text).

ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS allergy_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allergy_hold_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS allergy_hold_cleared_at timestamptz,
  ADD COLUMN IF NOT EXISTS allergy_hold_cleared_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'table_sessions_allergy_hold_cleared_by_fkey'
  ) THEN
    ALTER TABLE table_sessions
      ADD CONSTRAINT table_sessions_allergy_hold_cleared_by_fkey
      FOREIGN KEY (restaurant_id, allergy_hold_cleared_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL (allergy_hold_cleared_by);
  END IF;
END
$$;
