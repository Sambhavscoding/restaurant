-- 0025_loyalty_ledger_completeness.sql
-- Make stamp_ledger_entries a complete ledger (enroll, earn, redeem, opening_balance)
-- and enforce the 1-stamp-per-day rule across both enroll and earn entries.

ALTER TABLE stamp_ledger_entries
  ALTER COLUMN bill_id DROP NOT NULL;

ALTER TABLE stamp_ledger_entries
  ADD COLUMN IF NOT EXISTS entry_type text NOT NULL DEFAULT 'earn'
    CHECK (entry_type IN ('earn', 'enroll', 'redeem', 'opening_balance'));

-- Drop the unconditional (restaurant_id, primary_diner_id, earned_date) UNIQUE constraint
-- so enrollment/redemption entries do not collide with future same-day redemptions.
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'stamp_ledger_entries'
    AND c.contype = 'u'
    AND (
      SELECT array_agg(a.attname::text ORDER BY k.ord)
      FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
    ) = ARRAY['restaurant_id', 'primary_diner_id', 'earned_date'];

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE stamp_ledger_entries DROP CONSTRAINT %I', v_conname);
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_stamp_ledger_daily_earning
  ON stamp_ledger_entries (restaurant_id, primary_diner_id, earned_date)
  WHERE entry_type IN ('earn', 'enroll');

CREATE INDEX IF NOT EXISTS idx_stamp_ledger_card
  ON stamp_ledger_entries (restaurant_id, loyalty_card_id);

-- Backfill any existing loyalty_cards whose stamp_count differs from SUM(ledger.delta)
INSERT INTO stamp_ledger_entries (
  restaurant_id,
  loyalty_card_id,
  primary_diner_id,
  bill_id,
  earned_date,
  delta,
  entry_type
)
SELECT
  lc.restaurant_id,
  lc.id,
  lc.primary_diner_id,
  NULL,
  lc.created_at::date,
  lc.stamp_count - COALESCE(s.sum_delta, 0),
  'opening_balance'
FROM loyalty_cards lc
LEFT JOIN (
  SELECT loyalty_card_id, SUM(delta)::int AS sum_delta
  FROM stamp_ledger_entries
  GROUP BY loyalty_card_id
) s ON s.loyalty_card_id = lc.id
WHERE lc.stamp_count - COALESCE(s.sum_delta, 0) <> 0;
