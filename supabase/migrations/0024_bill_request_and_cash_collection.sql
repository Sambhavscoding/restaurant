-- Bill request and waiter cash-collection tracking columns.

ALTER TABLE bills
  ADD COLUMN IF NOT EXISTS bill_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS cash_collected_at timestamptz,
  ADD COLUMN IF NOT EXISTS cash_collected_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'bills_cash_collected_by_fkey'
  ) THEN
    ALTER TABLE bills
      ADD CONSTRAINT bills_cash_collected_by_fkey
      FOREIGN KEY (restaurant_id, cash_collected_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL (cash_collected_by);
  END IF;
END
$$;
