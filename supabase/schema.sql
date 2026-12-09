-- Generated schema-only dump from PostgreSQL 16 after applying migrations 0001 through 0018.
-- Do not edit manually; regenerate from supabase/migrations/*.sql.

--
-- PostgreSQL database dump
--

\restrict NnCXCsdrU992fyGPMPGCcSfRZgmFwm69vvubyPhVjJ6RrCK7YyceKFzJ6Kvefid

-- Dumped from database version 16.16
-- Dumped by pg_dump version 16.16

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: app; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA app;


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: check_active_ws_sessions(uuid[], uuid[]); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.check_active_ws_sessions(p_staff_session_ids uuid[], p_table_session_ids uuid[]) RETURNS TABLE(session_kind text, session_id uuid, is_active boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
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


--
-- Name: cleanup_expired_allergy_declarations(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.cleanup_expired_allergy_declarations() RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app'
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


--
-- Name: cleanup_expired_ws_tickets(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.cleanup_expired_ws_tickets() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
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


--
-- Name: consume_ws_ticket(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.consume_ws_ticket(p_token_hash text) RETURNS TABLE(actor_type text, restaurant_id uuid, role text, staff_id uuid, staff_session_id uuid, table_session_id uuid, table_id uuid, session_expires_at timestamp with time zone)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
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


--
-- Name: current_restaurant_id(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.current_restaurant_id() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
  SELECT nullif(current_setting('app.current_restaurant_id', true), '')::uuid;
$$;


--
-- Name: lookup_active_staff_for_login(text, text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_active_staff_for_login(p_email text, p_restaurant_slug text DEFAULT NULL::text) RETURNS TABLE(restaurant_id uuid, staff_id uuid, email text, display_name text, role text, is_active boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app'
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


--
-- Name: lookup_guest_session_by_token_hash(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_guest_session_by_token_hash(p_token_hash text) RETURNS TABLE(restaurant_id uuid, table_session_id uuid, table_id uuid, table_number text, session_status text, primary_diner_id uuid, controller_revoked_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app'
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


--
-- Name: lookup_loyalty_session_by_token_hash(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_loyalty_session_by_token_hash(p_token_hash text) RETURNS TABLE(session_id uuid, restaurant_id uuid, primary_diner_id uuid, loyalty_card_id uuid, expires_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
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


--
-- Name: lookup_payment_attempt_by_provider_id(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_payment_attempt_by_provider_id(p_provider_payment_id text) RETURNS TABLE(attempt_id uuid, restaurant_id uuid, bill_id uuid, amount_paise integer, status text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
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


--
-- Name: lookup_restaurant_by_slug(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_restaurant_by_slug(p_slug text) RETURNS TABLE(restaurant_id uuid, restaurant_name text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'app'
    AS $$
  SELECT r.id AS restaurant_id, r.name AS restaurant_name
  FROM public.restaurants r
  WHERE r.slug = pg_catalog.btrim(p_slug)
    AND r.is_active = true
  LIMIT 1;
$$;


--
-- Name: lookup_staff_session_by_token_hash(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_staff_session_by_token_hash(p_token_hash text) RETURNS TABLE(session_id uuid, restaurant_id uuid, staff_id uuid, email text, display_name text, role text, is_active boolean, expires_at timestamp with time zone, revoked_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app'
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


--
-- Name: lookup_table_by_qr_token(text); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.lookup_table_by_qr_token(p_qr_token text) RETURNS TABLE(restaurant_id uuid, restaurant_name text, restaurant_slug text, table_id uuid, table_number text, table_status text, table_is_active boolean, active_session_id uuid, has_controller boolean, control_claim_expires_at timestamp with time zone, join_locked_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app'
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


--
-- Name: sweep_due_service_escalations(); Type: FUNCTION; Schema: app; Owner: -
--

CREATE FUNCTION app.sweep_due_service_escalations() RETURNS TABLE(id uuid, restaurant_id uuid, table_session_id uuid, request_type text, escalate_at timestamp with time zone, escalated_at timestamp with time zone)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'app'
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


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: allergy_declarations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.allergy_declarations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    order_id uuid NOT NULL,
    details_text text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.allergy_declarations FORCE ROW LEVEL SECURITY;


--
-- Name: audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    actor_type text NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    target_type text NOT NULL,
    target_id uuid,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.audit_events FORCE ROW LEVEL SECURITY;


--
-- Name: bills; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_session_id uuid NOT NULL,
    subtotal_paise integer DEFAULT 0 NOT NULL,
    tax_paise integer DEFAULT 0 NOT NULL,
    total_paise integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    paid_method text,
    paid_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    loyalty_offer_outcome text,
    rating_score integer,
    private_feedback text,
    rated_at timestamp with time zone,
    CONSTRAINT bills_loyalty_offer_outcome_check CHECK ((loyalty_offer_outcome = ANY (ARRAY['offered'::text, 'accepted'::text, 'declined'::text]))),
    CONSTRAINT bills_paid_method_check CHECK ((paid_method = ANY (ARRAY['cash'::text, 'upi'::text, 'card'::text]))),
    CONSTRAINT bills_rating_score_check CHECK (((rating_score >= 1) AND (rating_score <= 5))),
    CONSTRAINT bills_status_check CHECK ((status = ANY (ARRAY['open'::text, 'paid'::text]))),
    CONSTRAINT bills_subtotal_paise_check CHECK ((subtotal_paise >= 0)),
    CONSTRAINT bills_tax_paise_check CHECK ((tax_paise >= 0)),
    CONSTRAINT bills_total_paise_check CHECK ((total_paise >= 0))
);

ALTER TABLE ONLY public.bills FORCE ROW LEVEL SECURITY;


--
-- Name: cart_proposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cart_proposals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_session_id uuid NOT NULL,
    base_cart_version integer NOT NULL,
    operations jsonb NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    applied_at timestamp with time zone,
    applied_cart_version integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.cart_proposals FORCE ROW LEVEL SECURITY;


--
-- Name: loyalty_access_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.loyalty_access_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    primary_diner_id uuid NOT NULL,
    loyalty_card_id uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.loyalty_access_sessions FORCE ROW LEVEL SECURITY;


--
-- Name: loyalty_cards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.loyalty_cards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    primary_diner_id uuid NOT NULL,
    verified_email text NOT NULL,
    stamp_count integer DEFAULT 2 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT loyalty_cards_stamp_count_check CHECK ((stamp_count >= 0))
);

ALTER TABLE ONLY public.loyalty_cards FORCE ROW LEVEL SECURITY;


--
-- Name: marketing_consents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.marketing_consents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    primary_diner_id uuid NOT NULL,
    opted_in boolean DEFAULT false NOT NULL,
    notice_version text NOT NULL,
    source text NOT NULL,
    withdrawn_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.marketing_consents FORCE ROW LEVEL SECURITY;


--
-- Name: menu_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.menu_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    name_en text NOT NULL,
    name_hi text,
    name_bn text,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.menu_categories FORCE ROW LEVEL SECURITY;


--
-- Name: menu_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.menu_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    category_id uuid NOT NULL,
    name_en text NOT NULL,
    name_hi text,
    name_bn text,
    description_en text,
    description_hi text,
    description_bn text,
    price_paise integer NOT NULL,
    prep_minutes integer DEFAULT 15 NOT NULL,
    dietary_tag text DEFAULT 'veg'::text NOT NULL,
    allergen_tags text[] DEFAULT '{}'::text[] NOT NULL,
    allergen_verified boolean DEFAULT false NOT NULL,
    is_available boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    allergen_verified_by uuid,
    allergen_verified_at timestamp with time zone,
    search_aliases text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT menu_items_dietary_tag_check CHECK ((dietary_tag = ANY (ARRAY['veg'::text, 'non_veg'::text, 'jain'::text]))),
    CONSTRAINT menu_items_prep_minutes_check CHECK ((prep_minutes > 0)),
    CONSTRAINT menu_items_price_paise_check CHECK ((price_paise >= 0))
);

ALTER TABLE ONLY public.menu_items FORCE ROW LEVEL SECURITY;


--
-- Name: order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    order_id uuid NOT NULL,
    menu_item_id uuid NOT NULL,
    item_name_snapshot text NOT NULL,
    unit_price_paise integer NOT NULL,
    quantity integer NOT NULL,
    notes text,
    gst_rate_bps integer DEFAULT 500 NOT NULL,
    CONSTRAINT order_items_gst_rate_bps_check CHECK (((gst_rate_bps >= 0) AND (gst_rate_bps <= 2800))),
    CONSTRAINT order_items_quantity_check CHECK ((quantity > 0)),
    CONSTRAINT order_items_unit_price_paise_check CHECK ((unit_price_paise >= 0))
);

ALTER TABLE ONLY public.order_items FORCE ROW LEVEL SECURITY;


--
-- Name: orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_session_id uuid NOT NULL,
    cart_id uuid,
    cart_version integer,
    idempotency_key text NOT NULL,
    status text DEFAULT 'Sent'::text NOT NULL,
    allergy_hold boolean DEFAULT false NOT NULL,
    allergy_checked_by uuid,
    allergy_checked_at timestamp with time zone,
    cancelled_by uuid,
    cancel_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    subtotal_paise integer DEFAULT 0 NOT NULL,
    tax_paise integer DEFAULT 0 NOT NULL,
    total_paise integer DEFAULT 0 NOT NULL,
    expected_ready_at timestamp with time zone,
    cancel_acknowledged_at timestamp with time zone,
    is_updated boolean DEFAULT false NOT NULL,
    CONSTRAINT orders_status_check CHECK ((status = ANY (ARRAY['Sent'::text, 'Allergy check pending'::text, 'Accepted'::text, 'Preparing'::text, 'Ready'::text, 'Served'::text, 'Cancelled'::text]))),
    CONSTRAINT orders_subtotal_paise_check CHECK ((subtotal_paise >= 0)),
    CONSTRAINT orders_tax_paise_check CHECK ((tax_paise >= 0)),
    CONSTRAINT orders_total_paise_check CHECK ((total_paise >= 0))
);

ALTER TABLE ONLY public.orders FORCE ROW LEVEL SECURITY;


--
-- Name: otp_challenges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.otp_challenges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    purpose text NOT NULL,
    staff_id uuid,
    primary_diner_id uuid,
    bill_id uuid,
    email_normalized text NOT NULL,
    code_hmac text NOT NULL,
    wrong_attempts integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    invalidated_at timestamp with time zone,
    ip_hash text NOT NULL,
    device_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT otp_challenges_check CHECK ((((purpose = 'staff_login'::text) AND (staff_id IS NOT NULL) AND (primary_diner_id IS NULL)) OR ((purpose = ANY (ARRAY['loyalty_enroll'::text, 'loyalty_access'::text])) AND (primary_diner_id IS NOT NULL) AND (staff_id IS NULL)))),
    CONSTRAINT otp_challenges_purpose_check CHECK ((purpose = ANY (ARRAY['staff_login'::text, 'loyalty_enroll'::text, 'loyalty_access'::text])))
);

ALTER TABLE ONLY public.otp_challenges FORCE ROW LEVEL SECURITY;


--
-- Name: outlets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outlets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    gst_rate_bps integer DEFAULT 500 NOT NULL,
    service_escalation_seconds integer DEFAULT 120 NOT NULL,
    CONSTRAINT outlets_gst_rate_bps_check CHECK (((gst_rate_bps >= 0) AND (gst_rate_bps <= 2800))),
    CONSTRAINT outlets_service_escalation_seconds_check CHECK (((service_escalation_seconds >= 30) AND (service_escalation_seconds <= 900)))
);

ALTER TABLE ONLY public.outlets FORCE ROW LEVEL SECURITY;


--
-- Name: payment_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    bill_id uuid NOT NULL,
    method text NOT NULL,
    amount_paise integer NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    provider_payment_id text,
    idempotency_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    provider text DEFAULT 'test_simulator'::text NOT NULL,
    expires_at timestamp with time zone,
    failure_reason text,
    CONSTRAINT payment_attempts_amount_paise_check CHECK ((amount_paise > 0)),
    CONSTRAINT payment_attempts_method_check CHECK ((method = ANY (ARRAY['cash'::text, 'upi'::text, 'card'::text]))),
    CONSTRAINT payment_attempts_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'succeeded'::text, 'failed'::text, 'expired'::text])))
);

ALTER TABLE ONLY public.payment_attempts FORCE ROW LEVEL SECURITY;


--
-- Name: payment_webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_webhook_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    provider text NOT NULL,
    provider_event_id text NOT NULL,
    payload jsonb NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.payment_webhook_events FORCE ROW LEVEL SECURITY;


--
-- Name: primary_diners; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.primary_diners (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    phone_hash text NOT NULL,
    phone_last4 character(4) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.primary_diners FORCE ROW LEVEL SECURITY;


--
-- Name: recovery_order_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recovery_order_checks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    order_id uuid NOT NULL,
    recorded_state text DEFAULT 'needs_check'::text NOT NULL,
    fresh_allergy_checked boolean DEFAULT false NOT NULL,
    checked_by uuid,
    checked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT recovery_order_checks_recorded_state_check CHECK ((recorded_state = ANY (ARRAY['needs_check'::text, 'not_started'::text, 'preparing'::text, 'ready'::text, 'served'::text, 'unclear'::text])))
);

ALTER TABLE ONLY public.recovery_order_checks FORCE ROW LEVEL SECURITY;


--
-- Name: recovery_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recovery_states (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    started_by uuid,
    started_at timestamp with time zone,
    ended_by uuid,
    ended_at timestamp with time zone,
    notes text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.recovery_states FORCE ROW LEVEL SECURITY;


--
-- Name: recovery_table_checks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recovery_table_checks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_id uuid NOT NULL,
    payments_reconciled boolean DEFAULT false NOT NULL,
    codes_reconciled boolean DEFAULT false NOT NULL,
    checked_by uuid,
    checked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.recovery_table_checks FORCE ROW LEVEL SECURITY;


--
-- Name: restaurants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.restaurants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.restaurants FORCE ROW LEVEL SECURITY;


--
-- Name: reward_redemptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reward_redemptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    loyalty_card_id uuid NOT NULL,
    bill_id uuid NOT NULL,
    reward_tier text NOT NULL,
    redeemed_at timestamp with time zone DEFAULT now() NOT NULL,
    idempotency_key text,
    CONSTRAINT reward_redemptions_reward_tier_check CHECK ((reward_tier = ANY (ARRAY['5_stamp'::text, '10_stamp'::text])))
);

ALTER TABLE ONLY public.reward_redemptions FORCE ROW LEVEL SECURITY;


--
-- Name: service_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.service_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_session_id uuid NOT NULL,
    request_type text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    escalate_at timestamp with time zone NOT NULL,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acknowledged_at timestamp with time zone,
    acknowledged_by uuid,
    escalated_at timestamp with time zone,
    resolved_by uuid,
    CONSTRAINT service_requests_request_type_check CHECK ((request_type = ANY (ARRAY['call_waiter'::text, 'water'::text, 'tissues'::text, 'cutlery'::text, 'cleaning'::text, 'cash_collection'::text]))),
    CONSTRAINT service_requests_status_check CHECK ((status = ANY (ARRAY['open'::text, 'escalated'::text, 'resolved'::text])))
);

ALTER TABLE ONLY public.service_requests FORCE ROW LEVEL SECURITY;


--
-- Name: shared_cart_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_cart_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    cart_id uuid NOT NULL,
    menu_item_id uuid NOT NULL,
    quantity integer NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shared_cart_items_quantity_check CHECK (((quantity > 0) AND (quantity <= 20)))
);

ALTER TABLE ONLY public.shared_cart_items FORCE ROW LEVEL SECURITY;


--
-- Name: shared_carts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shared_carts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_session_id uuid NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT shared_carts_status_check CHECK ((status = ANY (ARRAY['open'::text, 'submitted'::text])))
);

ALTER TABLE ONLY public.shared_carts FORCE ROW LEVEL SECURITY;


--
-- Name: staff_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_memberships (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    email text NOT NULL,
    display_name text NOT NULL,
    role text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    deactivated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT staff_memberships_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'waiter'::text, 'kitchen'::text])))
);

ALTER TABLE ONLY public.staff_memberships FORCE ROW LEVEL SECURITY;


--
-- Name: staff_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.staff_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    staff_id uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.staff_sessions FORCE ROW LEVEL SECURITY;


--
-- Name: stamp_ledger_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stamp_ledger_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    loyalty_card_id uuid NOT NULL,
    primary_diner_id uuid NOT NULL,
    bill_id uuid NOT NULL,
    earned_date date NOT NULL,
    delta integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.stamp_ledger_entries FORCE ROW LEVEL SECURITY;


--
-- Name: table_join_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.table_join_attempts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_session_id uuid NOT NULL,
    device_hash text NOT NULL,
    ip_hash text NOT NULL,
    attempted_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.table_join_attempts FORCE ROW LEVEL SECURITY;


--
-- Name: table_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.table_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    table_id uuid NOT NULL,
    join_code character(4) NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    primary_diner_id uuid,
    join_locked_at timestamp with time zone,
    join_alert_acknowledged_at timestamp with time zone,
    join_alert_acknowledged_by uuid,
    controller_token_hash text,
    controller_claimed_at timestamp with time zone,
    controller_revoked_at timestamp with time zone,
    control_claim_expires_at timestamp with time zone,
    CONSTRAINT table_sessions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'closed'::text])))
);

ALTER TABLE ONLY public.table_sessions FORCE ROW LEVEL SECURITY;


--
-- Name: tables; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tables (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    outlet_id uuid NOT NULL,
    table_number text NOT NULL,
    qr_token text NOT NULL,
    status text DEFAULT 'Empty'::text NOT NULL,
    assigned_waiter_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    deactivated_at timestamp with time zone,
    CONSTRAINT tables_status_check CHECK ((status = ANY (ARRAY['Empty'::text, 'Occupied'::text, 'Bill requested'::text, 'Needs cleaning'::text])))
);

ALTER TABLE ONLY public.tables FORCE ROW LEVEL SECURITY;


--
-- Name: ws_tickets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ws_tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    restaurant_id uuid NOT NULL,
    token_hash text NOT NULL,
    actor_type text NOT NULL,
    role text NOT NULL,
    staff_id uuid,
    staff_session_id uuid,
    table_session_id uuid,
    table_id uuid,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ws_tickets_actor_type_check CHECK ((actor_type = ANY (ARRAY['staff'::text, 'guest'::text]))),
    CONSTRAINT ws_tickets_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'waiter'::text, 'kitchen'::text, 'guest'::text])))
);

ALTER TABLE ONLY public.ws_tickets FORCE ROW LEVEL SECURITY;


--
-- Name: allergy_declarations allergy_declarations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.allergy_declarations
    ADD CONSTRAINT allergy_declarations_pkey PRIMARY KEY (id);


--
-- Name: allergy_declarations allergy_declarations_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.allergy_declarations
    ADD CONSTRAINT allergy_declarations_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: audit_events audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);


--
-- Name: audit_events audit_events_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: bills bills_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bills
    ADD CONSTRAINT bills_pkey PRIMARY KEY (id);


--
-- Name: bills bills_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bills
    ADD CONSTRAINT bills_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: bills bills_restaurant_id_table_session_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bills
    ADD CONSTRAINT bills_restaurant_id_table_session_id_key UNIQUE (restaurant_id, table_session_id);


--
-- Name: cart_proposals cart_proposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cart_proposals
    ADD CONSTRAINT cart_proposals_pkey PRIMARY KEY (id);


--
-- Name: cart_proposals cart_proposals_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cart_proposals
    ADD CONSTRAINT cart_proposals_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: loyalty_access_sessions loyalty_access_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_access_sessions
    ADD CONSTRAINT loyalty_access_sessions_pkey PRIMARY KEY (id);


--
-- Name: loyalty_access_sessions loyalty_access_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_access_sessions
    ADD CONSTRAINT loyalty_access_sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: loyalty_cards loyalty_cards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_cards
    ADD CONSTRAINT loyalty_cards_pkey PRIMARY KEY (id);


--
-- Name: loyalty_cards loyalty_cards_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_cards
    ADD CONSTRAINT loyalty_cards_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: loyalty_cards loyalty_cards_restaurant_id_primary_diner_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_cards
    ADD CONSTRAINT loyalty_cards_restaurant_id_primary_diner_id_key UNIQUE (restaurant_id, primary_diner_id);


--
-- Name: marketing_consents marketing_consents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.marketing_consents
    ADD CONSTRAINT marketing_consents_pkey PRIMARY KEY (id);


--
-- Name: marketing_consents marketing_consents_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.marketing_consents
    ADD CONSTRAINT marketing_consents_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: menu_categories menu_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_categories
    ADD CONSTRAINT menu_categories_pkey PRIMARY KEY (id);


--
-- Name: menu_categories menu_categories_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_categories
    ADD CONSTRAINT menu_categories_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: menu_items menu_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_items
    ADD CONSTRAINT menu_items_pkey PRIMARY KEY (id);


--
-- Name: menu_items menu_items_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_items
    ADD CONSTRAINT menu_items_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: order_items order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_pkey PRIMARY KEY (id);


--
-- Name: order_items order_items_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: orders orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);


--
-- Name: orders orders_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: orders orders_restaurant_id_table_session_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_table_session_id_idempotency_key_key UNIQUE (restaurant_id, table_session_id, idempotency_key);


--
-- Name: otp_challenges otp_challenges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_challenges
    ADD CONSTRAINT otp_challenges_pkey PRIMARY KEY (id);


--
-- Name: otp_challenges otp_challenges_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_challenges
    ADD CONSTRAINT otp_challenges_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: outlets outlets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outlets
    ADD CONSTRAINT outlets_pkey PRIMARY KEY (id);


--
-- Name: outlets outlets_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outlets
    ADD CONSTRAINT outlets_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: payment_attempts payment_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT payment_attempts_pkey PRIMARY KEY (id);


--
-- Name: payment_attempts payment_attempts_restaurant_id_bill_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT payment_attempts_restaurant_id_bill_id_idempotency_key_key UNIQUE (restaurant_id, bill_id, idempotency_key);


--
-- Name: payment_attempts payment_attempts_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT payment_attempts_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: payment_webhook_events payment_webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_webhook_events
    ADD CONSTRAINT payment_webhook_events_pkey PRIMARY KEY (id);


--
-- Name: payment_webhook_events payment_webhook_events_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_webhook_events
    ADD CONSTRAINT payment_webhook_events_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: payment_webhook_events payment_webhook_events_restaurant_id_provider_provider_even_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_webhook_events
    ADD CONSTRAINT payment_webhook_events_restaurant_id_provider_provider_even_key UNIQUE (restaurant_id, provider, provider_event_id);


--
-- Name: primary_diners primary_diners_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.primary_diners
    ADD CONSTRAINT primary_diners_pkey PRIMARY KEY (id);


--
-- Name: primary_diners primary_diners_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.primary_diners
    ADD CONSTRAINT primary_diners_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: primary_diners primary_diners_restaurant_id_phone_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.primary_diners
    ADD CONSTRAINT primary_diners_restaurant_id_phone_hash_key UNIQUE (restaurant_id, phone_hash);


--
-- Name: recovery_order_checks recovery_order_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_order_checks
    ADD CONSTRAINT recovery_order_checks_pkey PRIMARY KEY (id);


--
-- Name: recovery_order_checks recovery_order_checks_restaurant_id_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_order_checks
    ADD CONSTRAINT recovery_order_checks_restaurant_id_order_id_key UNIQUE (restaurant_id, order_id);


--
-- Name: recovery_states recovery_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_states
    ADD CONSTRAINT recovery_states_pkey PRIMARY KEY (id);


--
-- Name: recovery_states recovery_states_restaurant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_states
    ADD CONSTRAINT recovery_states_restaurant_id_key UNIQUE (restaurant_id);


--
-- Name: recovery_table_checks recovery_table_checks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_table_checks
    ADD CONSTRAINT recovery_table_checks_pkey PRIMARY KEY (id);


--
-- Name: recovery_table_checks recovery_table_checks_restaurant_id_table_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_table_checks
    ADD CONSTRAINT recovery_table_checks_restaurant_id_table_id_key UNIQUE (restaurant_id, table_id);


--
-- Name: restaurants restaurants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restaurants
    ADD CONSTRAINT restaurants_pkey PRIMARY KEY (id);


--
-- Name: restaurants restaurants_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.restaurants
    ADD CONSTRAINT restaurants_slug_key UNIQUE (slug);


--
-- Name: reward_redemptions reward_redemptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT reward_redemptions_pkey PRIMARY KEY (id);


--
-- Name: reward_redemptions reward_redemptions_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT reward_redemptions_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: service_requests service_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_pkey PRIMARY KEY (id);


--
-- Name: service_requests service_requests_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: shared_cart_items shared_cart_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_cart_items
    ADD CONSTRAINT shared_cart_items_pkey PRIMARY KEY (id);


--
-- Name: shared_cart_items shared_cart_items_restaurant_id_cart_id_menu_item_id_notes_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_cart_items
    ADD CONSTRAINT shared_cart_items_restaurant_id_cart_id_menu_item_id_notes_key UNIQUE (restaurant_id, cart_id, menu_item_id, notes);


--
-- Name: shared_cart_items shared_cart_items_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_cart_items
    ADD CONSTRAINT shared_cart_items_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: shared_carts shared_carts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_carts
    ADD CONSTRAINT shared_carts_pkey PRIMARY KEY (id);


--
-- Name: shared_carts shared_carts_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_carts
    ADD CONSTRAINT shared_carts_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: staff_memberships staff_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_memberships
    ADD CONSTRAINT staff_memberships_pkey PRIMARY KEY (id);


--
-- Name: staff_memberships staff_memberships_restaurant_id_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_memberships
    ADD CONSTRAINT staff_memberships_restaurant_id_email_key UNIQUE (restaurant_id, email);


--
-- Name: staff_memberships staff_memberships_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_memberships
    ADD CONSTRAINT staff_memberships_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: staff_sessions staff_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_sessions
    ADD CONSTRAINT staff_sessions_pkey PRIMARY KEY (id);


--
-- Name: staff_sessions staff_sessions_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_sessions
    ADD CONSTRAINT staff_sessions_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: staff_sessions staff_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_sessions
    ADD CONSTRAINT staff_sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: stamp_ledger_entries stamp_ledger_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_pkey PRIMARY KEY (id);


--
-- Name: stamp_ledger_entries stamp_ledger_entries_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: stamp_ledger_entries stamp_ledger_entries_restaurant_id_primary_diner_id_earned__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_restaurant_id_primary_diner_id_earned__key UNIQUE (restaurant_id, primary_diner_id, earned_date);


--
-- Name: table_join_attempts table_join_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_join_attempts
    ADD CONSTRAINT table_join_attempts_pkey PRIMARY KEY (id);


--
-- Name: table_join_attempts table_join_attempts_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_join_attempts
    ADD CONSTRAINT table_join_attempts_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: table_sessions table_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_sessions
    ADD CONSTRAINT table_sessions_pkey PRIMARY KEY (id);


--
-- Name: table_sessions table_sessions_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_sessions
    ADD CONSTRAINT table_sessions_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: tables tables_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_pkey PRIMARY KEY (id);


--
-- Name: tables tables_restaurant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_restaurant_id_id_key UNIQUE (restaurant_id, id);


--
-- Name: tables tables_restaurant_id_qr_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_restaurant_id_qr_token_key UNIQUE (restaurant_id, qr_token);


--
-- Name: tables tables_restaurant_id_table_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_restaurant_id_table_number_key UNIQUE (restaurant_id, table_number);


--
-- Name: ws_tickets ws_tickets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ws_tickets
    ADD CONSTRAINT ws_tickets_pkey PRIMARY KEY (id);


--
-- Name: ws_tickets ws_tickets_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ws_tickets
    ADD CONSTRAINT ws_tickets_token_hash_key UNIQUE (token_hash);


--
-- Name: idx_menu_items_active_avail; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_items_active_avail ON public.menu_items USING btree (restaurant_id, is_active, is_available);


--
-- Name: idx_menu_items_search_aliases; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_menu_items_search_aliases ON public.menu_items USING gin (search_aliases);


--
-- Name: idx_orders_kitchen_queue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_orders_kitchen_queue ON public.orders USING btree (restaurant_id, created_at, id) WHERE ((status = ANY (ARRAY['Accepted'::text, 'Preparing'::text, 'Ready'::text])) OR ((status = 'Cancelled'::text) AND (cancel_acknowledged_at IS NULL)));


--
-- Name: idx_otp_challenges_diner_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_otp_challenges_diner_lookup ON public.otp_challenges USING btree (restaurant_id, primary_diner_id, created_at DESC) WHERE (primary_diner_id IS NOT NULL);


--
-- Name: idx_otp_challenges_rate_device; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_otp_challenges_rate_device ON public.otp_challenges USING btree (device_hash, created_at DESC);


--
-- Name: idx_otp_challenges_rate_ip; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_otp_challenges_rate_ip ON public.otp_challenges USING btree (ip_hash, created_at DESC);


--
-- Name: idx_otp_challenges_staff_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_otp_challenges_staff_lookup ON public.otp_challenges USING btree (restaurant_id, staff_id, created_at DESC) WHERE (staff_id IS NOT NULL);


--
-- Name: idx_payment_attempts_provider_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_payment_attempts_provider_id ON public.payment_attempts USING btree (provider_payment_id) WHERE (provider_payment_id IS NOT NULL);


--
-- Name: idx_service_requests_due_escalation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_service_requests_due_escalation ON public.service_requests USING btree (status, escalate_at) WHERE ((status = 'open'::text) AND (acknowledged_at IS NULL) AND (escalated_at IS NULL));


--
-- Name: idx_table_join_attempts_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_table_join_attempts_lookup ON public.table_join_attempts USING btree (restaurant_id, table_session_id, attempted_at DESC);


--
-- Name: idx_table_sessions_controller_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_table_sessions_controller_token_hash ON public.table_sessions USING btree (controller_token_hash) WHERE (controller_token_hash IS NOT NULL);


--
-- Name: idx_tables_active; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tables_active ON public.tables USING btree (restaurant_id, is_active);


--
-- Name: idx_ws_tickets_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ws_tickets_expires_at ON public.ws_tickets USING btree (expires_at);


--
-- Name: idx_ws_tickets_used_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ws_tickets_used_at ON public.ws_tickets USING btree (used_at) WHERE (used_at IS NOT NULL);


--
-- Name: uq_orders_cart_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_orders_cart_id ON public.orders USING btree (restaurant_id, cart_id) WHERE (cart_id IS NOT NULL);


--
-- Name: uq_reward_redemptions_idempotency; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_reward_redemptions_idempotency ON public.reward_redemptions USING btree (restaurant_id, loyalty_card_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: uq_shared_carts_open_session; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_shared_carts_open_session ON public.shared_carts USING btree (restaurant_id, table_session_id) WHERE (status = 'open'::text);


--
-- Name: uq_table_sessions_active_code; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_table_sessions_active_code ON public.table_sessions USING btree (restaurant_id, join_code) WHERE ((status = 'active'::text) AND (join_code IS NOT NULL));


--
-- Name: uq_table_sessions_active_table; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_table_sessions_active_table ON public.table_sessions USING btree (restaurant_id, table_id) WHERE (status = 'active'::text);


--
-- Name: allergy_declarations allergy_declarations_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.allergy_declarations
    ADD CONSTRAINT allergy_declarations_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: allergy_declarations allergy_declarations_restaurant_id_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.allergy_declarations
    ADD CONSTRAINT allergy_declarations_restaurant_id_order_id_fkey FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: audit_events audit_events_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: bills bills_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bills
    ADD CONSTRAINT bills_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: bills bills_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bills
    ADD CONSTRAINT bills_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: cart_proposals cart_proposals_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cart_proposals
    ADD CONSTRAINT cart_proposals_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: cart_proposals cart_proposals_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cart_proposals
    ADD CONSTRAINT cart_proposals_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: loyalty_access_sessions loyalty_access_sessions_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_access_sessions
    ADD CONSTRAINT loyalty_access_sessions_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: loyalty_access_sessions loyalty_access_sessions_restaurant_id_loyalty_card_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_access_sessions
    ADD CONSTRAINT loyalty_access_sessions_restaurant_id_loyalty_card_id_fkey FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES public.loyalty_cards(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: loyalty_access_sessions loyalty_access_sessions_restaurant_id_primary_diner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_access_sessions
    ADD CONSTRAINT loyalty_access_sessions_restaurant_id_primary_diner_id_fkey FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES public.primary_diners(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: loyalty_cards loyalty_cards_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_cards
    ADD CONSTRAINT loyalty_cards_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: loyalty_cards loyalty_cards_restaurant_id_primary_diner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_cards
    ADD CONSTRAINT loyalty_cards_restaurant_id_primary_diner_id_fkey FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES public.primary_diners(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: marketing_consents marketing_consents_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.marketing_consents
    ADD CONSTRAINT marketing_consents_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: marketing_consents marketing_consents_restaurant_id_primary_diner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.marketing_consents
    ADD CONSTRAINT marketing_consents_restaurant_id_primary_diner_id_fkey FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES public.primary_diners(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: menu_categories menu_categories_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_categories
    ADD CONSTRAINT menu_categories_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: menu_items menu_items_allergen_verified_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_items
    ADD CONSTRAINT menu_items_allergen_verified_by_fkey FOREIGN KEY (restaurant_id, allergen_verified_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: menu_items menu_items_restaurant_id_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_items
    ADD CONSTRAINT menu_items_restaurant_id_category_id_fkey FOREIGN KEY (restaurant_id, category_id) REFERENCES public.menu_categories(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: menu_items menu_items_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.menu_items
    ADD CONSTRAINT menu_items_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: order_items order_items_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: order_items order_items_restaurant_id_menu_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_restaurant_id_menu_item_id_fkey FOREIGN KEY (restaurant_id, menu_item_id) REFERENCES public.menu_items(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: order_items order_items_restaurant_id_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_items
    ADD CONSTRAINT order_items_restaurant_id_order_id_fkey FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: orders orders_restaurant_id_allergy_checked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_allergy_checked_by_fkey FOREIGN KEY (restaurant_id, allergy_checked_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: orders orders_restaurant_id_cancelled_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_cancelled_by_fkey FOREIGN KEY (restaurant_id, cancelled_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: orders orders_restaurant_id_cart_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_cart_id_fkey FOREIGN KEY (restaurant_id, cart_id) REFERENCES public.shared_carts(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: orders orders_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: orders orders_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orders
    ADD CONSTRAINT orders_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: otp_challenges otp_challenges_restaurant_id_bill_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_challenges
    ADD CONSTRAINT otp_challenges_restaurant_id_bill_id_fkey FOREIGN KEY (restaurant_id, bill_id) REFERENCES public.bills(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: otp_challenges otp_challenges_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_challenges
    ADD CONSTRAINT otp_challenges_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: otp_challenges otp_challenges_restaurant_id_primary_diner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_challenges
    ADD CONSTRAINT otp_challenges_restaurant_id_primary_diner_id_fkey FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES public.primary_diners(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: otp_challenges otp_challenges_restaurant_id_staff_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.otp_challenges
    ADD CONSTRAINT otp_challenges_restaurant_id_staff_id_fkey FOREIGN KEY (restaurant_id, staff_id) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: outlets outlets_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outlets
    ADD CONSTRAINT outlets_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: payment_attempts payment_attempts_restaurant_id_bill_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT payment_attempts_restaurant_id_bill_id_fkey FOREIGN KEY (restaurant_id, bill_id) REFERENCES public.bills(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: payment_attempts payment_attempts_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_attempts
    ADD CONSTRAINT payment_attempts_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: payment_webhook_events payment_webhook_events_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_webhook_events
    ADD CONSTRAINT payment_webhook_events_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: primary_diners primary_diners_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.primary_diners
    ADD CONSTRAINT primary_diners_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: recovery_order_checks recovery_order_checks_restaurant_id_checked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_order_checks
    ADD CONSTRAINT recovery_order_checks_restaurant_id_checked_by_fkey FOREIGN KEY (restaurant_id, checked_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: recovery_order_checks recovery_order_checks_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_order_checks
    ADD CONSTRAINT recovery_order_checks_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: recovery_order_checks recovery_order_checks_restaurant_id_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_order_checks
    ADD CONSTRAINT recovery_order_checks_restaurant_id_order_id_fkey FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: recovery_states recovery_states_restaurant_id_ended_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_states
    ADD CONSTRAINT recovery_states_restaurant_id_ended_by_fkey FOREIGN KEY (restaurant_id, ended_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: recovery_states recovery_states_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_states
    ADD CONSTRAINT recovery_states_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: recovery_states recovery_states_restaurant_id_started_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_states
    ADD CONSTRAINT recovery_states_restaurant_id_started_by_fkey FOREIGN KEY (restaurant_id, started_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: recovery_table_checks recovery_table_checks_restaurant_id_checked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_table_checks
    ADD CONSTRAINT recovery_table_checks_restaurant_id_checked_by_fkey FOREIGN KEY (restaurant_id, checked_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: recovery_table_checks recovery_table_checks_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_table_checks
    ADD CONSTRAINT recovery_table_checks_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: recovery_table_checks recovery_table_checks_restaurant_id_table_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_table_checks
    ADD CONSTRAINT recovery_table_checks_restaurant_id_table_id_fkey FOREIGN KEY (restaurant_id, table_id) REFERENCES public.tables(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: reward_redemptions reward_redemptions_restaurant_id_bill_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT reward_redemptions_restaurant_id_bill_id_fkey FOREIGN KEY (restaurant_id, bill_id) REFERENCES public.bills(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: reward_redemptions reward_redemptions_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT reward_redemptions_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: reward_redemptions reward_redemptions_restaurant_id_loyalty_card_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT reward_redemptions_restaurant_id_loyalty_card_id_fkey FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES public.loyalty_cards(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: service_requests service_requests_ack_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_ack_by_fkey FOREIGN KEY (restaurant_id, acknowledged_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: service_requests service_requests_resolved_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_resolved_by_fkey FOREIGN KEY (restaurant_id, resolved_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: service_requests service_requests_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: service_requests service_requests_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.service_requests
    ADD CONSTRAINT service_requests_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: shared_cart_items shared_cart_items_restaurant_id_cart_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_cart_items
    ADD CONSTRAINT shared_cart_items_restaurant_id_cart_id_fkey FOREIGN KEY (restaurant_id, cart_id) REFERENCES public.shared_carts(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: shared_cart_items shared_cart_items_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_cart_items
    ADD CONSTRAINT shared_cart_items_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: shared_cart_items shared_cart_items_restaurant_id_menu_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_cart_items
    ADD CONSTRAINT shared_cart_items_restaurant_id_menu_item_id_fkey FOREIGN KEY (restaurant_id, menu_item_id) REFERENCES public.menu_items(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: shared_carts shared_carts_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_carts
    ADD CONSTRAINT shared_carts_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: shared_carts shared_carts_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shared_carts
    ADD CONSTRAINT shared_carts_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: staff_memberships staff_memberships_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_memberships
    ADD CONSTRAINT staff_memberships_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: staff_sessions staff_sessions_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_sessions
    ADD CONSTRAINT staff_sessions_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: staff_sessions staff_sessions_restaurant_id_staff_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.staff_sessions
    ADD CONSTRAINT staff_sessions_restaurant_id_staff_id_fkey FOREIGN KEY (restaurant_id, staff_id) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: stamp_ledger_entries stamp_ledger_entries_restaurant_id_bill_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_restaurant_id_bill_id_fkey FOREIGN KEY (restaurant_id, bill_id) REFERENCES public.bills(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: stamp_ledger_entries stamp_ledger_entries_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: stamp_ledger_entries stamp_ledger_entries_restaurant_id_loyalty_card_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_restaurant_id_loyalty_card_id_fkey FOREIGN KEY (restaurant_id, loyalty_card_id) REFERENCES public.loyalty_cards(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: stamp_ledger_entries stamp_ledger_entries_restaurant_id_primary_diner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stamp_ledger_entries
    ADD CONSTRAINT stamp_ledger_entries_restaurant_id_primary_diner_id_fkey FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES public.primary_diners(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: table_join_attempts table_join_attempts_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_join_attempts
    ADD CONSTRAINT table_join_attempts_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: table_join_attempts table_join_attempts_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_join_attempts
    ADD CONSTRAINT table_join_attempts_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: table_sessions table_sessions_alert_ack_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_sessions
    ADD CONSTRAINT table_sessions_alert_ack_by_fkey FOREIGN KEY (restaurant_id, join_alert_acknowledged_by) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: table_sessions table_sessions_primary_diner_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_sessions
    ADD CONSTRAINT table_sessions_primary_diner_fkey FOREIGN KEY (restaurant_id, primary_diner_id) REFERENCES public.primary_diners(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: table_sessions table_sessions_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_sessions
    ADD CONSTRAINT table_sessions_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: table_sessions table_sessions_restaurant_id_table_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_sessions
    ADD CONSTRAINT table_sessions_restaurant_id_table_id_fkey FOREIGN KEY (restaurant_id, table_id) REFERENCES public.tables(restaurant_id, id) ON DELETE RESTRICT;


--
-- Name: tables tables_restaurant_id_assigned_waiter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_restaurant_id_assigned_waiter_id_fkey FOREIGN KEY (restaurant_id, assigned_waiter_id) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE SET NULL;


--
-- Name: tables tables_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: tables tables_restaurant_id_outlet_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tables
    ADD CONSTRAINT tables_restaurant_id_outlet_id_fkey FOREIGN KEY (restaurant_id, outlet_id) REFERENCES public.outlets(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: ws_tickets ws_tickets_restaurant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ws_tickets
    ADD CONSTRAINT ws_tickets_restaurant_id_fkey FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;


--
-- Name: ws_tickets ws_tickets_restaurant_id_staff_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ws_tickets
    ADD CONSTRAINT ws_tickets_restaurant_id_staff_id_fkey FOREIGN KEY (restaurant_id, staff_id) REFERENCES public.staff_memberships(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: ws_tickets ws_tickets_restaurant_id_staff_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ws_tickets
    ADD CONSTRAINT ws_tickets_restaurant_id_staff_session_id_fkey FOREIGN KEY (restaurant_id, staff_session_id) REFERENCES public.staff_sessions(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: ws_tickets ws_tickets_restaurant_id_table_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ws_tickets
    ADD CONSTRAINT ws_tickets_restaurant_id_table_session_id_fkey FOREIGN KEY (restaurant_id, table_session_id) REFERENCES public.table_sessions(restaurant_id, id) ON DELETE CASCADE;


--
-- Name: allergy_declarations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.allergy_declarations ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;

--
-- Name: bills; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bills ENABLE ROW LEVEL SECURITY;

--
-- Name: cart_proposals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cart_proposals ENABLE ROW LEVEL SECURITY;

--
-- Name: loyalty_access_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.loyalty_access_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: loyalty_cards; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.loyalty_cards ENABLE ROW LEVEL SECURITY;

--
-- Name: marketing_consents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.marketing_consents ENABLE ROW LEVEL SECURITY;

--
-- Name: menu_categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.menu_categories ENABLE ROW LEVEL SECURITY;

--
-- Name: menu_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;

--
-- Name: order_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

--
-- Name: orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

--
-- Name: otp_challenges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.otp_challenges ENABLE ROW LEVEL SECURITY;

--
-- Name: outlets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outlets ENABLE ROW LEVEL SECURITY;

--
-- Name: payment_attempts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payment_attempts ENABLE ROW LEVEL SECURITY;

--
-- Name: payment_webhook_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payment_webhook_events ENABLE ROW LEVEL SECURITY;

--
-- Name: primary_diners; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.primary_diners ENABLE ROW LEVEL SECURITY;

--
-- Name: recovery_order_checks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.recovery_order_checks ENABLE ROW LEVEL SECURITY;

--
-- Name: recovery_states; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.recovery_states ENABLE ROW LEVEL SECURITY;

--
-- Name: recovery_table_checks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.recovery_table_checks ENABLE ROW LEVEL SECURITY;

--
-- Name: restaurants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;

--
-- Name: reward_redemptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.reward_redemptions ENABLE ROW LEVEL SECURITY;

--
-- Name: service_requests; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.service_requests ENABLE ROW LEVEL SECURITY;

--
-- Name: shared_cart_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shared_cart_items ENABLE ROW LEVEL SECURITY;

--
-- Name: shared_carts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shared_carts ENABLE ROW LEVEL SECURITY;

--
-- Name: staff_memberships; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.staff_memberships ENABLE ROW LEVEL SECURITY;

--
-- Name: staff_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.staff_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: stamp_ledger_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.stamp_ledger_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: table_join_attempts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.table_join_attempts ENABLE ROW LEVEL SECURITY;

--
-- Name: table_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.table_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: tables; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tables ENABLE ROW LEVEL SECURITY;

--
-- Name: allergy_declarations tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.allergy_declarations USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: audit_events tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.audit_events USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: bills tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.bills USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: cart_proposals tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.cart_proposals USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: loyalty_access_sessions tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.loyalty_access_sessions USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: loyalty_cards tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.loyalty_cards USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: marketing_consents tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.marketing_consents USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: menu_categories tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.menu_categories USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: menu_items tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.menu_items USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: order_items tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.order_items USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: orders tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.orders USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: otp_challenges tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.otp_challenges USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: outlets tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.outlets USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: payment_attempts tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.payment_attempts USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: payment_webhook_events tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.payment_webhook_events USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: primary_diners tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.primary_diners USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: recovery_order_checks tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.recovery_order_checks USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: recovery_states tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.recovery_states USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: recovery_table_checks tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.recovery_table_checks USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: restaurants tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.restaurants USING ((id = app.current_restaurant_id())) WITH CHECK ((id = app.current_restaurant_id()));


--
-- Name: reward_redemptions tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.reward_redemptions USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: service_requests tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.service_requests USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: shared_cart_items tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.shared_cart_items USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: shared_carts tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.shared_carts USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: staff_memberships tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.staff_memberships USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: staff_sessions tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.staff_sessions USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: stamp_ledger_entries tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.stamp_ledger_entries USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: table_join_attempts tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.table_join_attempts USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: table_sessions tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.table_sessions USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: tables tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.tables USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: ws_tickets tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.ws_tickets USING ((restaurant_id = app.current_restaurant_id())) WITH CHECK ((restaurant_id = app.current_restaurant_id()));


--
-- Name: ws_tickets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ws_tickets ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--

\unrestrict NnCXCsdrU992fyGPMPGCcSfRZgmFwm69vvubyPhVjJ6RrCK7YyceKFzJ6Kvefid

