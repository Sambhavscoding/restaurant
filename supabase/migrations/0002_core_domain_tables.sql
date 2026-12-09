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
