-- Step 2: Drop legacy table_sessions.failed_attempts and table_sessions.locked_until (lockouts use table_join_attempts + join_locked_at).
BEGIN;

ALTER TABLE table_sessions
  DROP COLUMN IF EXISTS failed_attempts,
  DROP COLUMN IF EXISTS locked_until;

COMMIT;
