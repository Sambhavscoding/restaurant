-- Combined Supabase / PostgreSQL Schema (0001 through 0011)
-- Generated from supabase/migrations/*.sql

-- ============================================================================
-- Source: 0001_tenant_foundation.sql
-- ============================================================================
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

-- ============================================================================
-- Source: 0002_core_domain_tables.sql
-- ============================================================================
-- RO-02: Core Version 1 domain tables with strict restaurant_id scoping,
-- tenant-safe composite foreign keys, and forced Row-Level Security.

-- 1. Staff & Auth (RO-03)
CREATE TABLE IF NOT EXISTS staff_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  email text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'waiter', 'kitchen')),
  is_active boolean NOT NULL DEFAULT true,
  deactivated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, email)
);

CREATE TABLE IF NOT EXISTS staff_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  staff_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, staff_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE CASCADE
);

-- 2. Tables & Sessions (RO-05)
CREATE TABLE IF NOT EXISTS tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  outlet_id uuid NOT NULL,
  table_number text NOT NULL,
  qr_token text NOT NULL,
  status text NOT NULL DEFAULT 'Empty' CHECK (status IN ('Empty', 'Occupied', 'Bill requested', 'Needs cleaning')),
  assigned_waiter_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, table_number),
  UNIQUE (restaurant_id, qr_token),
  FOREIGN KEY (restaurant_id, outlet_id) REFERENCES outlets(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, assigned_waiter_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS table_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_id uuid NOT NULL,
  join_code char(4) NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_id) REFERENCES tables(restaurant_id, id) ON DELETE RESTRICT
);

-- 3. Menu (RO-04)
CREATE TABLE IF NOT EXISTS menu_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  name_en text NOT NULL,
  name_hi text,
  name_bn text,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id)
);

CREATE TABLE IF NOT EXISTS menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  category_id uuid NOT NULL,
  name_en text NOT NULL,
  name_hi text,
  name_bn text,
  description_en text,
  description_hi text,
  description_bn text,
  price_paise integer NOT NULL CHECK (price_paise >= 0),
  prep_minutes integer NOT NULL DEFAULT 15 CHECK (prep_minutes > 0),
  dietary_tag text NOT NULL DEFAULT 'veg' CHECK (dietary_tag IN ('veg', 'non_veg', 'jain')),
  allergen_tags text[] NOT NULL DEFAULT '{}',
  allergen_verified boolean NOT NULL DEFAULT false,
  is_available boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, category_id) REFERENCES menu_categories(restaurant_id, id) ON DELETE RESTRICT
);

-- 4. Primary Diners & Shared Carts (RO-06)
CREATE TABLE IF NOT EXISTS primary_diners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  phone_hash text NOT NULL,
  phone_last4 char(4) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, phone_hash)
);

CREATE TABLE IF NOT EXISTS shared_carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cart_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  guest_token_hash text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  primary_diner_id uuid,
  joined_at timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE SET NULL
);

-- 5. Orders, Allergies, Kitchen & Service Requests (RO-07, RO-09)
CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  cart_id uuid,
  cart_version integer,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'Sent' CHECK (
    status IN ('Sent', 'Allergy check pending', 'Accepted', 'Preparing', 'Ready', 'Served', 'Cancelled')
  ),
  allergy_hold boolean NOT NULL DEFAULT false,
  allergy_checked_by uuid,
  allergy_checked_at timestamptz,
  cancelled_by uuid,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, table_session_id, idempotency_key),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (restaurant_id, cart_id) REFERENCES shared_carts(restaurant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (restaurant_id, allergy_checked_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (restaurant_id, cancelled_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  item_name_snapshot text NOT NULL,
  unit_price_paise integer NOT NULL CHECK (unit_price_paise >= 0),
  quantity integer NOT NULL CHECK (quantity > 0),
  notes text,
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, order_id) REFERENCES orders(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, menu_item_id) REFERENCES menu_items(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS allergy_declarations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  details_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, order_id) REFERENCES orders(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS kitchen_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'preparing', 'ready', 'cancelled')),
  expected_ready_at timestamptz,
  cancel_acknowledged_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, order_id),
  FOREIGN KEY (restaurant_id, order_id) REFERENCES orders(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS service_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  request_type text NOT NULL CHECK (request_type IN ('call_waiter', 'water', 'tissues', 'cutlery', 'cleaning', 'cash_collection')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'resolved')),
  escalate_at timestamptz NOT NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

-- 6. Bills & Payments (RO-10, RO-14)
CREATE TABLE IF NOT EXISTS bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  subtotal_paise integer NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  tax_paise integer NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise integer NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid')),
  paid_method text CHECK (paid_method IN ('cash', 'upi', 'card')),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, table_session_id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS payment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  bill_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('cash', 'upi', 'card')),
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'expired')),
  provider_payment_id text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, bill_id, idempotency_key),
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, provider, provider_event_id)
);

-- 7. Loyalty, Consent & Ratings (RO-11)
CREATE TABLE IF NOT EXISTS loyalty_card_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('offered', 'accepted', 'declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, bill_id),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS loyalty_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  verified_email text NOT NULL,
  stamp_count integer NOT NULL DEFAULT 2 CHECK (stamp_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, primary_diner_id),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS stamp_ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  loyalty_card_id uuid NOT NULL,
  primary_diner_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  earned_date date NOT NULL,
  delta integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, primary_diner_id, earned_date),
  FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES loyalty_cards(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS reward_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  loyalty_card_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  reward_tier text NOT NULL CHECK (reward_tier IN ('5_stamp', '10_stamp')),
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES loyalty_cards(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  bill_id uuid NOT NULL,
  score integer NOT NULL CHECK (score BETWEEN 1 AND 5),
  private_feedback text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, bill_id),
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS marketing_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  opted_in boolean NOT NULL DEFAULT false,
  notice_version text NOT NULL,
  source text NOT NULL,
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE
);

-- 8. Audit Events (RO-13: append-only for app_api_user)
CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  actor_type text NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id)
);

-- Apply FORCE ROW LEVEL SECURITY + tenant_isolation policy to all domain tables
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'staff_memberships',
    'staff_sessions',
    'tables',
    'table_sessions',
    'menu_categories',
    'menu_items',
    'primary_diners',
    'shared_carts',
    'cart_members',
    'orders',
    'order_items',
    'allergy_declarations',
    'kitchen_tickets',
    'service_requests',
    'bills',
    'payment_attempts',
    'payment_webhook_events',
    'loyalty_card_offers',
    'loyalty_cards',
    'stamp_ledger_entries',
    'reward_redemptions',
    'ratings',
    'marketing_consents',
    'audit_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (restaurant_id = app.current_restaurant_id()) WITH CHECK (restaurant_id = app.current_restaurant_id())',
      tbl
    );
  END LOOP;
END
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  staff_memberships,
  staff_sessions,
  tables,
  table_sessions,
  menu_categories,
  menu_items,
  primary_diners,
  shared_carts,
  cart_members,
  orders,
  order_items,
  allergy_declarations,
  kitchen_tickets,
  service_requests,
  bills,
  payment_attempts,
  payment_webhook_events,
  loyalty_card_offers,
  loyalty_cards,
  stamp_ledger_entries,
  reward_redemptions,
  ratings,
  marketing_consents
TO app_api_user;

-- Audit history is append-only for ordinary application roles
GRANT SELECT, INSERT ON audit_events TO app_api_user;
REVOKE UPDATE, DELETE ON audit_events FROM app_api_user;

-- ============================================================================
-- Source: 0003_staff_auth_otp.sql
-- ============================================================================
-- RO-03: Staff OTP challenges and narrow SECURITY DEFINER pre-tenant lookup functions.

CREATE TABLE IF NOT EXISTS staff_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  staff_id uuid NOT NULL,
  email_normalized text NOT NULL,
  code_hmac text NOT NULL,
  wrong_attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  invalidated_at timestamptz,
  ip_hash text NOT NULL,
  device_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, staff_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_staff_otp_lookup
  ON staff_otp_challenges (restaurant_id, staff_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_staff_otp_rate_ip
  ON staff_otp_challenges (ip_hash, created_at DESC);

ALTER TABLE staff_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_otp_challenges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON staff_otp_challenges;
CREATE POLICY tenant_isolation ON staff_otp_challenges
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_otp_challenges TO app_api_user;

-- Narrow SECURITY DEFINER lookup for pre-tenant staff email login
CREATE OR REPLACE FUNCTION app.lookup_active_staff_for_login(
  p_email text,
  p_restaurant_slug text DEFAULT NULL
)
RETURNS TABLE (
  restaurant_id uuid,
  staff_id uuid,
  email text,
  display_name text,
  role text,
  is_active boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    sm.restaurant_id,
    sm.id AS staff_id,
    sm.email,
    sm.display_name,
    sm.role,
    sm.is_active
  FROM staff_memberships sm
  JOIN restaurants r ON r.id = sm.restaurant_id
  WHERE lower(sm.email) = lower(trim(p_email))
    AND r.is_active = true
    AND (p_restaurant_slug IS NULL OR r.slug = trim(p_restaurant_slug))
  LIMIT 2;
$$;

-- Narrow SECURITY DEFINER lookup for session cookie token hash
CREATE OR REPLACE FUNCTION app.lookup_staff_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  session_id uuid,
  restaurant_id uuid,
  staff_id uuid,
  email text,
  display_name text,
  role text,
  is_active boolean,
  expires_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    ss.id AS session_id,
    ss.restaurant_id,
    ss.staff_id,
    sm.email,
    sm.display_name,
    sm.role,
    sm.is_active,
    ss.expires_at,
    ss.revoked_at
  FROM staff_sessions ss
  JOIN staff_memberships sm
    ON sm.restaurant_id = ss.restaurant_id
   AND sm.id = ss.staff_id
  WHERE ss.token_hash = p_token_hash
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.lookup_active_staff_for_login(text, text) TO app_api_user;
GRANT EXECUTE ON FUNCTION app.lookup_staff_session_by_token_hash(text) TO app_api_user;

-- ============================================================================
-- Source: 0004_menu_and_setup.sql
-- ============================================================================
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

-- ============================================================================
-- Source: 0005_table_sessions.sql
-- ============================================================================
-- RO-05: Table sessions, QR join, 4-digit code uniqueness, attempt lockouts, and guest lookups.

ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS primary_diner_id uuid,
  ADD COLUMN IF NOT EXISTS join_locked_at timestamptz,
  ADD COLUMN IF NOT EXISTS join_alert_acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS join_alert_acknowledged_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'table_sessions_primary_diner_fkey'
  ) THEN
    ALTER TABLE table_sessions
      ADD CONSTRAINT table_sessions_primary_diner_fkey
      FOREIGN KEY (restaurant_id, primary_diner_id)
      REFERENCES primary_diners(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'table_sessions_alert_ack_by_fkey'
  ) THEN
    ALTER TABLE table_sessions
      ADD CONSTRAINT table_sessions_alert_ack_by_fkey
      FOREIGN KEY (restaurant_id, join_alert_acknowledged_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;
END
$$;

-- At most one active session per table, and at most one active session per 4-digit code per restaurant.
CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_table
  ON table_sessions (restaurant_id, table_id)
  WHERE status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_code
  ON table_sessions (restaurant_id, join_code)
  WHERE status = 'active' AND join_code IS NOT NULL;

-- Wrong join attempts (stores hashed device/IP only; never stores entered codes).
CREATE TABLE IF NOT EXISTS table_join_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  device_hash text NOT NULL,
  ip_hash text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_table_join_attempts_lookup
  ON table_join_attempts (restaurant_id, table_session_id, attempted_at DESC);

ALTER TABLE table_join_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE table_join_attempts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON table_join_attempts;
CREATE POLICY tenant_isolation ON table_join_attempts
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON table_join_attempts TO app_api_user;

-- Narrow SECURITY DEFINER lookup for QR token before entering tenant transaction
CREATE OR REPLACE FUNCTION app.lookup_table_by_qr_token(
  p_qr_token text
)
RETURNS TABLE (
  restaurant_id uuid,
  restaurant_name text,
  restaurant_slug text,
  table_id uuid,
  table_number text,
  table_status text,
  table_is_active boolean,
  active_session_id uuid,
  has_primary_diner boolean,
  join_locked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    t.restaurant_id,
    r.name AS restaurant_name,
    r.slug AS restaurant_slug,
    t.id AS table_id,
    t.table_number,
    t.status AS table_status,
    t.is_active AS table_is_active,
    ts.id AS active_session_id,
    (ts.primary_diner_id IS NOT NULL) AS has_primary_diner,
    ts.join_locked_at
  FROM tables t
  JOIN restaurants r ON r.id = t.restaurant_id
  LEFT JOIN table_sessions ts
    ON ts.restaurant_id = t.restaurant_id
   AND ts.table_id = t.id
   AND ts.status = 'active'
  WHERE t.qr_token = trim(p_qr_token)
    AND r.is_active = true
  LIMIT 1;
$$;

-- Narrow SECURITY DEFINER lookup for guest session cookie token hash
CREATE OR REPLACE FUNCTION app.lookup_guest_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  cart_member_id uuid,
  restaurant_id uuid,
  table_session_id uuid,
  table_id uuid,
  table_number text,
  session_status text,
  is_primary boolean,
  primary_diner_id uuid,
  disconnected_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    cm.id AS cart_member_id,
    cm.restaurant_id,
    cm.table_session_id,
    ts.table_id,
    t.table_number,
    ts.status AS session_status,
    cm.is_primary,
    cm.primary_diner_id,
    cm.disconnected_at
  FROM cart_members cm
  JOIN table_sessions ts
    ON ts.restaurant_id = cm.restaurant_id
   AND ts.id = cm.table_session_id
  JOIN tables t
    ON t.restaurant_id = ts.restaurant_id
   AND t.id = ts.table_id
  WHERE cm.guest_token_hash = p_token_hash
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.lookup_table_by_qr_token(text) TO app_api_user;
GRANT EXECUTE ON FUNCTION app.lookup_guest_session_by_token_hash(text) TO app_api_user;

-- ============================================================================
-- Source: 0006_single_controller_and_carts.sql
-- ============================================================================
-- RO-05 single-controller delta & RO-06 controller-owned table cart + configurable GST.
-- Note: `cart_members` (from 0002) is DEPRECATED and unused from RO-05/RO-06 onward;
-- it will be dropped in a later cleanup migration after RO-06 tests pass.

-- 1. Configurable outlet GST (basis points: 0 = 0%, 500 = 5% prototype default)
ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS gst_rate_bps integer NOT NULL DEFAULT 500
  CHECK (gst_rate_bps >= 0 AND gst_rate_bps <= 2800);

-- 2. Single-controller columns on table_sessions
ALTER TABLE table_sessions
  ADD COLUMN IF NOT EXISTS controller_token_hash text,
  ADD COLUMN IF NOT EXISTS controller_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS controller_revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS control_claim_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_table_sessions_controller_token_hash
  ON table_sessions (controller_token_hash)
  WHERE controller_token_hash IS NOT NULL;

-- Update SECURITY DEFINER lookup functions for single-controller model
DROP FUNCTION IF EXISTS app.lookup_table_by_qr_token(text);
CREATE OR REPLACE FUNCTION app.lookup_table_by_qr_token(
  p_qr_token text
)
RETURNS TABLE (
  restaurant_id uuid,
  restaurant_name text,
  restaurant_slug text,
  table_id uuid,
  table_number text,
  table_status text,
  table_is_active boolean,
  active_session_id uuid,
  has_controller boolean,
  control_claim_expires_at timestamptz,
  join_locked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    t.restaurant_id,
    r.name AS restaurant_name,
    r.slug AS restaurant_slug,
    t.id AS table_id,
    t.table_number,
    t.status AS table_status,
    t.is_active AS table_is_active,
    ts.id AS active_session_id,
    (ts.controller_token_hash IS NOT NULL AND ts.controller_revoked_at IS NULL) AS has_controller,
    ts.control_claim_expires_at,
    ts.join_locked_at
  FROM tables t
  JOIN restaurants r ON r.id = t.restaurant_id
  LEFT JOIN table_sessions ts
    ON ts.restaurant_id = t.restaurant_id
   AND ts.table_id = t.id
   AND ts.status = 'active'
  WHERE t.qr_token = trim(p_qr_token)
    AND r.is_active = true
  LIMIT 1;
$$;

DROP FUNCTION IF EXISTS app.lookup_guest_session_by_token_hash(text);
CREATE OR REPLACE FUNCTION app.lookup_guest_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  restaurant_id uuid,
  table_session_id uuid,
  table_id uuid,
  table_number text,
  session_status text,
  primary_diner_id uuid,
  controller_revoked_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  SELECT
    ts.restaurant_id,
    ts.id AS table_session_id,
    ts.table_id,
    t.table_number,
    ts.status AS session_status,
    ts.primary_diner_id,
    ts.controller_revoked_at
  FROM table_sessions ts
  JOIN tables t
    ON t.restaurant_id = ts.restaurant_id
   AND t.id = ts.table_id
  WHERE ts.controller_token_hash = p_token_hash
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION app.lookup_table_by_qr_token(text) TO app_api_user;
GRANT EXECUTE ON FUNCTION app.lookup_guest_session_by_token_hash(text) TO app_api_user;

-- 3. Shared carts, cart items, proposals, and order snapshots (RO-06)
CREATE UNIQUE INDEX IF NOT EXISTS uq_shared_carts_open_session
  ON shared_carts (restaurant_id, table_session_id)
  WHERE status = 'open';

CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_cart_id
  ON orders (restaurant_id, cart_id)
  WHERE cart_id IS NOT NULL;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS subtotal_paise integer NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  ADD COLUMN IF NOT EXISTS tax_paise integer NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  ADD COLUMN IF NOT EXISTS total_paise integer NOT NULL DEFAULT 0 CHECK (total_paise >= 0);

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS gst_rate_bps integer NOT NULL DEFAULT 500 CHECK (gst_rate_bps >= 0 AND gst_rate_bps <= 2800);

CREATE TABLE IF NOT EXISTS shared_cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  cart_id uuid NOT NULL,
  menu_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0 AND quantity <= 20),
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  UNIQUE (restaurant_id, cart_id, menu_item_id, notes),
  FOREIGN KEY (restaurant_id, cart_id) REFERENCES shared_carts(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, menu_item_id) REFERENCES menu_items(restaurant_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS cart_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_session_id uuid NOT NULL,
  base_cart_version integer NOT NULL,
  operations jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  applied_at timestamptz,
  applied_cart_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, id),
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

ALTER TABLE shared_cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_cart_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON shared_cart_items;
CREATE POLICY tenant_isolation ON shared_cart_items
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

ALTER TABLE cart_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_proposals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON cart_proposals;
CREATE POLICY tenant_isolation ON cart_proposals
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON shared_cart_items, cart_proposals TO app_api_user;

-- ============================================================================
-- Source: 0007_orders_and_service_requests.sql
-- ============================================================================
-- RO-07: Order acceptance, cancellation, temporary allergy boundaries, and 120s service-request escalation.

ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS service_escalation_seconds integer NOT NULL DEFAULT 120
  CHECK (service_escalation_seconds >= 30 AND service_escalation_seconds <= 900);

ALTER TABLE service_requests
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
  ADD COLUMN IF NOT EXISTS acknowledged_by uuid,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolved_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'service_requests_ack_by_fkey'
  ) THEN
    ALTER TABLE service_requests
      ADD CONSTRAINT service_requests_ack_by_fkey
      FOREIGN KEY (restaurant_id, acknowledged_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'service_requests_resolved_by_fkey'
  ) THEN
    ALTER TABLE service_requests
      ADD CONSTRAINT service_requests_resolved_by_fkey
      FOREIGN KEY (restaurant_id, resolved_by)
      REFERENCES staff_memberships(restaurant_id, id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_service_requests_due_escalation
  ON service_requests (status, escalate_at)
  WHERE status = 'open' AND acknowledged_at IS NULL AND escalated_at IS NULL;

ALTER TABLE kitchen_tickets
  ADD COLUMN IF NOT EXISTS is_updated boolean NOT NULL DEFAULT false;

-- Atomic conditional escalation sweep across restaurants (safe under concurrent sweeps/instances)
CREATE OR REPLACE FUNCTION app.sweep_due_service_escalations()
RETURNS TABLE (
  id uuid,
  restaurant_id uuid,
  table_session_id uuid,
  request_type text,
  escalate_at timestamptz,
  escalated_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  UPDATE service_requests
  SET status = 'escalated',
      escalated_at = now()
  WHERE status = 'open'
    AND acknowledged_at IS NULL
    AND escalated_at IS NULL
    AND escalate_at <= now()
  RETURNING id, restaurant_id, table_session_id, request_type, escalate_at, escalated_at;
$$;

-- 24-hour / closed-session / terminal-order allergy-declaration cleanup backstop
CREATE OR REPLACE FUNCTION app.cleanup_expired_allergy_declarations()
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, app
AS $$
  WITH deleted AS (
    DELETE FROM allergy_declarations ad
    USING orders o
    LEFT JOIN table_sessions ts
      ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
    WHERE ad.restaurant_id = o.restaurant_id
      AND ad.order_id = o.id
      AND (
        o.status IN ('Served', 'Cancelled')
        OR ts.status = 'closed'
        OR o.created_at < now() - interval '24 hours'
      )
    RETURNING ad.id
  )
  SELECT COUNT(*)::int FROM deleted;
$$;

GRANT EXECUTE ON FUNCTION app.sweep_due_service_escalations() TO app_api_user;
GRANT EXECUTE ON FUNCTION app.cleanup_expired_allergy_declarations() TO app_api_user;

-- ============================================================================
-- Source: 0008_ws_tickets.sql
-- ============================================================================
-- RO-08: Single-use WebSocket tickets, atomic consumption, batched session re-checks, and cleanup.

CREATE TABLE IF NOT EXISTS ws_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  actor_type text NOT NULL CHECK (actor_type IN ('staff', 'guest')),
  role text NOT NULL CHECK (role IN ('admin', 'waiter', 'kitchen', 'guest')),
  staff_id uuid,
  staff_session_id uuid,
  table_session_id uuid,
  table_id uuid,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, staff_id) REFERENCES staff_memberships(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, staff_session_id) REFERENCES staff_sessions(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, table_session_id) REFERENCES table_sessions(restaurant_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ws_tickets_expires_at
  ON ws_tickets (expires_at);

CREATE INDEX IF NOT EXISTS idx_ws_tickets_used_at
  ON ws_tickets (used_at)
  WHERE used_at IS NOT NULL;

ALTER TABLE ws_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ws_tickets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON ws_tickets;
CREATE POLICY tenant_isolation ON ws_tickets
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON ws_tickets TO app_api_user;

-- Atomically consume a single-use WS ticket and verify the underlying session is still active.
-- Returns zero rows for unknown, expired, already-used, or revoked tickets/sessions.
CREATE OR REPLACE FUNCTION app.consume_ws_ticket(
  p_token_hash text
)
RETURNS TABLE (
  actor_type text,
  restaurant_id uuid,
  role text,
  staff_id uuid,
  staff_session_id uuid,
  table_session_id uuid,
  table_id uuid,
  session_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
DECLARE
  v_ticket public.ws_tickets%ROWTYPE;
  v_staff_expires_at timestamptz;
  v_table_id uuid;
BEGIN
  UPDATE public.ws_tickets wt
  SET used_at = pg_catalog.now()
  WHERE wt.token_hash = p_token_hash
    AND wt.used_at IS NULL
    AND wt.expires_at > pg_catalog.now()
  RETURNING * INTO v_ticket;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_ticket.actor_type = 'staff' THEN
    SELECT ss.expires_at
    INTO v_staff_expires_at
    FROM public.staff_sessions ss
    JOIN public.staff_memberships sm
      ON sm.restaurant_id = ss.restaurant_id
     AND sm.id = ss.staff_id
    WHERE ss.id = v_ticket.staff_session_id
      AND ss.restaurant_id = v_ticket.restaurant_id
      AND ss.revoked_at IS NULL
      AND ss.expires_at > pg_catalog.now()
      AND sm.is_active = true
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN;
    END IF;

    RETURN QUERY
    SELECT
      v_ticket.actor_type,
      v_ticket.restaurant_id,
      v_ticket.role,
      v_ticket.staff_id,
      v_ticket.staff_session_id,
      NULL::uuid,
      NULL::uuid,
      v_staff_expires_at;
    RETURN;
  END IF;

  IF v_ticket.actor_type = 'guest' THEN
    SELECT ts.table_id
    INTO v_table_id
    FROM public.table_sessions ts
    WHERE ts.id = v_ticket.table_session_id
      AND ts.restaurant_id = v_ticket.restaurant_id
      AND ts.status = 'active'
      AND ts.controller_revoked_at IS NULL
    LIMIT 1;

    IF NOT FOUND THEN
      RETURN;
    END IF;

    RETURN QUERY
    SELECT
      v_ticket.actor_type,
      v_ticket.restaurant_id,
      v_ticket.role,
      NULL::uuid,
      NULL::uuid,
      v_ticket.table_session_id,
      v_table_id,
      NULL::timestamptz;
    RETURN;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.consume_ws_ticket(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.consume_ws_ticket(text) TO app_api_user;

-- Batched 5-minute session re-check across all connected sockets.
CREATE OR REPLACE FUNCTION app.check_active_ws_sessions(
  p_staff_session_ids uuid[],
  p_table_session_ids uuid[]
)
RETURNS TABLE (
  session_kind text,
  session_id uuid,
  is_active boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT
    'staff'::text AS session_kind,
    req.id AS session_id,
    EXISTS (
      SELECT 1
      FROM public.staff_sessions ss
      JOIN public.staff_memberships sm
        ON sm.restaurant_id = ss.restaurant_id
       AND sm.id = ss.staff_id
      WHERE ss.id = req.id
        AND ss.revoked_at IS NULL
        AND ss.expires_at > pg_catalog.now()
        AND sm.is_active = true
    ) AS is_active
  FROM pg_catalog.unnest(COALESCE(p_staff_session_ids, ARRAY[]::uuid[])) AS req(id)

  UNION ALL

  SELECT
    'guest'::text AS session_kind,
    req.id AS session_id,
    EXISTS (
      SELECT 1
      FROM public.table_sessions ts
      WHERE ts.id = req.id
        AND ts.status = 'active'
        AND ts.controller_revoked_at IS NULL
    ) AS is_active
  FROM pg_catalog.unnest(COALESCE(p_table_session_ids, ARRAY[]::uuid[])) AS req(id);
$$;

REVOKE ALL ON FUNCTION app.check_active_ws_sessions(uuid[], uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_active_ws_sessions(uuid[], uuid[]) TO app_api_user;

-- Periodic cleanup of expired/used WebSocket tickets.
CREATE OR REPLACE FUNCTION app.cleanup_expired_ws_tickets()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM public.ws_tickets
  WHERE expires_at < pg_catalog.now() - interval '5 minutes'
     OR (used_at IS NOT NULL AND used_at < pg_catalog.now() - interval '5 minutes');
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION app.cleanup_expired_ws_tickets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cleanup_expired_ws_tickets() TO app_api_user;

-- ============================================================================
-- Source: 0009_billing_and_payments.sql
-- ============================================================================
-- RO-10: Payment attempt metadata and hardened SECURITY DEFINER webhook lookup.

ALTER TABLE payment_attempts
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'test_simulator',
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS failure_reason text;

CREATE INDEX IF NOT EXISTS idx_payment_attempts_provider_id
  ON payment_attempts (provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.lookup_payment_attempt_by_provider_id(
  p_provider_payment_id text
)
RETURNS TABLE (
  attempt_id uuid,
  restaurant_id uuid,
  bill_id uuid,
  amount_paise integer,
  status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT
    pa.id AS attempt_id,
    pa.restaurant_id,
    pa.bill_id,
    pa.amount_paise,
    pa.status
  FROM public.payment_attempts pa
  WHERE pa.provider_payment_id = p_provider_payment_id
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app.lookup_payment_attempt_by_provider_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_payment_attempt_by_provider_id(text) TO app_api_user;

-- ============================================================================
-- Source: 0010_loyalty_otp_and_idempotency.sql
-- ============================================================================
-- RO-11: Loyalty email OTP challenges, accountless access sessions, redemption idempotency, and lookups.

CREATE TABLE IF NOT EXISTS loyalty_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  email_normalized text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('enroll', 'access')),
  bill_id uuid,
  code_hmac text NOT NULL,
  wrong_attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, bill_id) REFERENCES bills(restaurant_id, id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_loyalty_otp_lookup
  ON loyalty_otp_challenges (restaurant_id, primary_diner_id, created_at DESC);

ALTER TABLE loyalty_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_otp_challenges FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON loyalty_otp_challenges;
CREATE POLICY tenant_isolation ON loyalty_otp_challenges
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON loyalty_otp_challenges TO app_api_user;

CREATE TABLE IF NOT EXISTS loyalty_access_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  primary_diner_id uuid NOT NULL,
  loyalty_card_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES loyalty_cards(restaurant_id, id) ON DELETE CASCADE
);

ALTER TABLE loyalty_access_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE loyalty_access_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON loyalty_access_sessions;
CREATE POLICY tenant_isolation ON loyalty_access_sessions
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON loyalty_access_sessions TO app_api_user;

ALTER TABLE reward_redemptions
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reward_redemptions_idempotency
  ON reward_redemptions (restaurant_id, loyalty_card_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Pre-tenant restaurant slug lookup
CREATE OR REPLACE FUNCTION app.lookup_restaurant_by_slug(
  p_slug text
)
RETURNS TABLE (
  restaurant_id uuid,
  restaurant_name text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT r.id AS restaurant_id, r.name AS restaurant_name
  FROM public.restaurants r
  WHERE r.slug = pg_catalog.btrim(p_slug)
    AND r.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app.lookup_restaurant_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_restaurant_by_slug(text) TO app_api_user;

-- Pre-tenant loyalty access session lookup
CREATE OR REPLACE FUNCTION app.lookup_loyalty_session_by_token_hash(
  p_token_hash text
)
RETURNS TABLE (
  session_id uuid,
  restaurant_id uuid,
  primary_diner_id uuid,
  loyalty_card_id uuid,
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public, app
AS $$
  SELECT
    las.id AS session_id,
    las.restaurant_id,
    las.primary_diner_id,
    las.loyalty_card_id,
    las.expires_at
  FROM public.loyalty_access_sessions las
  WHERE las.token_hash = p_token_hash
    AND las.expires_at > pg_catalog.now()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app.lookup_loyalty_session_by_token_hash(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lookup_loyalty_session_by_token_hash(text) TO app_api_user;

-- ============================================================================
-- Source: 0011_recovery_mode.sql
-- ============================================================================
-- RO-13: Recovery mode state, order reconciliation checks, and table reconciliation checks.

CREATE TABLE IF NOT EXISTS recovery_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL UNIQUE REFERENCES restaurants(id) ON DELETE RESTRICT,
  is_active boolean NOT NULL DEFAULT false,
  started_by uuid,
  started_at timestamptz,
  ended_by uuid,
  ended_at timestamptz,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (restaurant_id, started_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL,
  FOREIGN KEY (restaurant_id, ended_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

ALTER TABLE recovery_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_states FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON recovery_states;
CREATE POLICY tenant_isolation ON recovery_states
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_states TO app_api_user;

CREATE TABLE IF NOT EXISTS recovery_order_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL,
  recorded_state text NOT NULL DEFAULT 'needs_check' CHECK (
    recorded_state IN ('needs_check', 'not_started', 'preparing', 'ready', 'served', 'unclear')
  ),
  fresh_allergy_checked boolean NOT NULL DEFAULT false,
  checked_by uuid,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, order_id),
  FOREIGN KEY (restaurant_id, order_id) REFERENCES orders(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, checked_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

ALTER TABLE recovery_order_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_order_checks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON recovery_order_checks;
CREATE POLICY tenant_isolation ON recovery_order_checks
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_order_checks TO app_api_user;

CREATE TABLE IF NOT EXISTS recovery_table_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  table_id uuid NOT NULL,
  payments_reconciled boolean NOT NULL DEFAULT false,
  codes_reconciled boolean NOT NULL DEFAULT false,
  checked_by uuid,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (restaurant_id, table_id),
  FOREIGN KEY (restaurant_id, table_id) REFERENCES tables(restaurant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (restaurant_id, checked_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL
);

ALTER TABLE recovery_table_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE recovery_table_checks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON recovery_table_checks;
CREATE POLICY tenant_isolation ON recovery_table_checks
  USING (restaurant_id = app.current_restaurant_id())
  WITH CHECK (restaurant_id = app.current_restaurant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON recovery_table_checks TO app_api_user;

