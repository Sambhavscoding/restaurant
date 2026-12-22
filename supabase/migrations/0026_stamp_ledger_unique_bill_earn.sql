-- 0026_stamp_ledger_unique_bill_earn.sql
-- Enforce at most one earned stamp per bill across all days.
-- Before applying to an existing DB, verify zero duplicates exist with:
--   SELECT restaurant_id, bill_id, COUNT(*) FROM stamp_ledger_entries
--   WHERE bill_id IS NOT NULL AND entry_type = 'earn'
--   GROUP BY restaurant_id, bill_id HAVING COUNT(*) > 1;
--
-- Note: 'enroll' and 'redeem' entries are intentionally excluded so a bill
-- may still carry an enrollment or redemption ledger entry alongside other rows.

CREATE UNIQUE INDEX IF NOT EXISTS idx_stamp_ledger_unique_bill_earn
  ON stamp_ledger_entries (restaurant_id, bill_id)
  WHERE bill_id IS NOT NULL AND entry_type = 'earn';
