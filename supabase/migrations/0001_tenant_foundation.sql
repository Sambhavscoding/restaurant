-- RO-02: Tenant-safe Supabase / PostgreSQL foundation
-- Standard PostgreSQL compatible; executed via direct/session connection (SUPABASE_DIRECT_URL).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS app;

-- Transaction-local tenant accessor (safe with Supabase transaction pooler)
CREATE OR REPLACE FUNCTION app.current_restaurant_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('app.current_restaurant_id', true), '')::uuid;
$$;

-- Restricted application role (NOBYPASSRLS) for routine API traffic
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_api_user') THEN
    CREATE ROLE app_api_user NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO app_api_user;
GRANT USAGE ON SCHEMA app TO app_api_user;
GRANT EXECUTE ON FUNCTION app.current_restaurant_id() TO app_api_user;

-- Root tenant entity: Restaurant
CREATE TABLE IF NOT EXISTS restaurants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON restaurants;
CREATE POLICY tenant_isolation ON restaurants
  USING (id = app.current_restaurant_id())
  WITH CHECK (id = app.current_restaurant_id());

-- Single outlet per restaurant in Version 1
CREATE TABLE IF NOT EXISTS outlets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  name text NOT NULL,
  table_count integer NOT NULL DEFAULT 15 CHECK (table_count > 0 AND table_count <= 200),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id)
);

ALTER TABLE outlets ENABLE ROW LEVEL SECURITY;
ALTER TABLE outlets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON outlets;
CREATE POLICY tenant_isolation ON outlets
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON restaurants, outlets TO app_api_user;
