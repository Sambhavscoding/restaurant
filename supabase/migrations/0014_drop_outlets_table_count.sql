-- Step 3: Drop outlets.table_count and its CHECK constraint (activeTableCount is derived from tables).
BEGIN;

ALTER TABLE outlets
  DROP CONSTRAINT IF EXISTS outlets_table_count_check,
  DROP COLUMN IF EXISTS table_count;

COMMIT;
