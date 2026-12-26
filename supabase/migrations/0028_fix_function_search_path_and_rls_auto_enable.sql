-- 0028_fix_function_search_path_and_rls_auto_enable.sql
-- 1. Set a fixed search_path on app.current_restaurant_id() and schema-qualify
--    pg_catalog references. Behavior is unchanged.
CREATE OR REPLACE FUNCTION app.current_restaurant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT nullif(pg_catalog.current_setting('app.current_restaurant_id', true), '')::pg_catalog.uuid;
$$;

-- 2. Revoke EXECUTE on public.rls_auto_enable() from PUBLIC, anon, and authenticated
--    if it exists (it is a Supabase-managed event trigger function not created by
--    this repo's migrations). The function and its event trigger are preserved.
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC';
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
      EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM anon';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE 'REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM authenticated';
    END IF;
  END IF;
END
$$;
