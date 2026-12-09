-- Step 1: Drop deprecated cart_members table (single-controller model uses table_sessions.controller_token_hash).
BEGIN;

DROP POLICY IF EXISTS tenant_isolation ON cart_members;
REVOKE ALL ON TABLE cart_members FROM app_api_user;
DROP TABLE IF EXISTS cart_members;

COMMIT;
