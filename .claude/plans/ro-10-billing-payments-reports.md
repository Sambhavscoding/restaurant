# Feature: RO-10 — Implement bill calculation, full-bill payments, and sales reports

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-10), `restaurant-ordering-architecture-updated` (§§6–7), `supabase/migrations/0002_core_domain_tables.sql` (`bills`, `payment_attempts`, `payment_webhook_events`), `apps/api/src/modules/orders/orders.service.ts`, and `apps/web/src/features/admin/billing/AdminOrdersCancelPanel.tsx`.

All requirements are settled upstream by RO-10, Architecture §§6–7, and the existing `0002` schema; no open clarifying questions block implementation.

## Feature Description

Implement full-bill calculation, display-only equal split, single-method full-bill payments (Cash, UPI, Card via a `PaymentGatewayAdapter` + `TestPaymentSimulatorAdapter`), webhook/reconciliation confirmation, table-session checkout closure, and daily admin sales reports:
- **Bill Calculation & Equal Split (`apps/api/src/modules/billing/`):**
  - Aggregates accepted+ orders (`Accepted`, `Preparing`, `Ready`, `Served`) for a `table_session_id` and excludes `Cancelled` orders, computing `subtotalPaise`, `taxPaise`, and `totalPaise` from `order_items`.
  - Persists/updates the `bills` row (`status = 'open'`) inside a tenant transaction, blocking bill mutations while a `pending` online payment attempt exists.
  - Provides display-only equal-split calculation (`splitCount` 1..20) on the UI; payment APIs enforce full-bill single-method payment and reject partial or mixed payments.
- **Full-Bill Payments & Test Simulator (`apps/api/src/modules/payments/`):**
  - `PaymentGatewayAdapter` interface + `TestPaymentSimulatorAdapter` (enforces `paymentMode === "test_only"`, zero live charges or production credentials).
  - `POST /api/payments/online` (guest controller or admin): creates a `pending` `payment_attempts` row with idempotency key (`UNIQUE (restaurant_id, bill_id, idempotency_key)`), rejecting if `totalPaise <= 0`, `bill.status === 'paid'`, partial amount is passed, or another `pending`/`succeeded` attempt exists.
  - `POST /api/payments/webhook` (raw-body HMAC signature verification + `payment_webhook_events` deduplication) and `POST /api/payments/:attemptId/reconcile` (gateway status check): mark an online attempt `succeeded` ONLY when bill, exact `amount_paise`, and `provider_payment_id` match. Admin cannot manually mark an online attempt paid. Failed/expired attempts permit retry or cash.
  - `POST /api/admin/billing/:billId/pay-cash` (`admin` only, idempotent): verifies cash collection, records `succeeded` cash `payment_attempts`, and marks `bills.status = 'paid'`.
  - Confirmed full payment atomically closes the `table_sessions` row (`status = 'closed'`, `closed_at = now()`, `controller_revoked_at = now()`), marks the table `Needs cleaning`, and emits `bill.paid` + `guests.disconnected` via `RealtimeHub`.
- **Admin Daily Collection Reports (`GET /api/admin/reports/daily`):**
  - Returns paid-bill count and gross collections grouped by `cash`, `upi`, and `card`, plus separate `pending` and `failed` attempt summaries, labelled `"external refunds not included"`.
- **Frontend UI (`/admin/billing` & `/table/orders`):**
  - Upgrade `/admin/billing` with open/paid bills, cash verification, test-simulator online payment check/retry, and the daily collection report.
  - Add bill summary + display-only equal split + guest online payment initiation (with test-simulator notice) on `/table/orders`.

## User Story

As an admin or diner
I want an accurate table bill with display-only equal split, safe full-bill payment by cash/UPI/card, automatic table-code expiry on payment, and daily collection totals
So that every table settles cleanly without double-charging, partial-payment bugs, or manual online overrides.

## Problem Statement

`bills`, `payment_attempts`, and `payment_webhook_events` tables exist in `0002_core_domain_tables.sql`, and `OrdersService.cancelOrder` already checks `payment_attempts`, but there is no billing calculation service, no payment state machine or gateway adapter, no webhook inbox handler, no daily collection report, and `/admin/billing` only shows order cancellations.

## Solution Statement

Add `0009_billing_and_payments.sql` (webhook lookup helper + attempt expiry/failure columns), implement `BillingService` and `PaymentsService` with `TestPaymentSimulatorAdapter` (behind `PaymentGatewayAdapter`), mount `/api/billing`, `/api/payments`, and `/api/admin/reports/daily`, wire `bill.paid` into `RealtimeHub`, and build the billing/payment/report UI in `/admin/billing` and `/table/orders`.

## Out of Scope / Non-Goals

- Not included: Live Razorpay/production credentials or real charges (RO-14, gated on owner approval).
- Not included: Item-level bill split, partial payments, mixed payment methods, or external refund tracking.
- Not included: Loyalty card offer/stamp issuance on paid bills (RO-11).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0009_billing_and_payments.sql`, `packages/shared/src/index.ts`, `apps/api/src/modules/billing/**`, `apps/api/src/modules/payments/**`, `apps/api/src/realtime/realtime-hub.ts`, `apps/api/src/app.ts`, `apps/web/src/features/admin/billing/**`, `apps/web/src/features/ordering/TableOrdersPanel.tsx`
**Dependencies**: `PaymentGatewayAdapter` (`TestPaymentSimulatorAdapter`), `bills`, `payment_attempts`, `payment_webhook_events`, `RealtimeHub`

## Related Work

**Implements**: RO-10 (`restaurant-qr-ordering.md` lines 146–160)
**Back-references**:
- `.claude/plans/ro-07-orders-allergy-service-requests.md` - Why: `cancelOrder` checks `payment_attempts` (`pending`, `succeeded`)
- `.claude/plans/ro-08-realtime-websockets-recovery.md` - Why: `RealtimeHub` broadcasts `bill.paid` and disconnects guest sockets on checkout

---

## CONTEXT REFERENCES

### Relevant Codebase Files IMPORTANT: YOU MUST READ THESE FILES BEFORE IMPLEMENTING!

- `supabase/migrations/0002_core_domain_tables.sql` (lines 212–254) - Why: `bills`, `payment_attempts`, `payment_webhook_events` schemas
- `apps/api/src/modules/orders/orders.service.ts` (lines 637–653) - Why: `cancelOrder` payment-attempt blocking check
- `apps/api/src/app.ts` (lines 43–135) - Why: `AppDependencies`, raw-body / JSON middleware, and router mounting
- `apps/api/src/realtime/realtime-hub.ts` (lines 430–650) - Why: `getAppHooks()` event broadcasting
- `apps/web/src/features/admin/billing/AdminOrdersCancelPanel.tsx` - Why: existing `/admin/billing` panel to extend with bills, payments, and daily reports
- `apps/web/src/features/ordering/TableOrdersPanel.tsx` - Why: guest view to add bill breakdown, display-only equal split, and online test-payment button

### New Files to Create

- `supabase/migrations/0009_billing_and_payments.sql` - `payment_attempts` (`provider`, `expires_at`, `failure_reason`) + hardened `SECURITY DEFINER` `app.lookup_payment_attempt_by_provider_id(text)`
- `apps/api/src/modules/billing/billing.service.ts` & `billing.routes.ts` - Bill calculation, listing, and daily collection report
- `apps/api/src/modules/payments/payment-gateway.adapter.ts` - `PaymentGatewayAdapter` + `TestPaymentSimulatorAdapter`
- `apps/api/src/modules/payments/payments.service.ts` & `payments.routes.ts` - Online attempt creation, webhook signature/dedup/matching, gateway reconcile, cash verification, and session checkout closure
- `apps/api/src/modules/billing/billing.test.ts` - Unit & HTTP tests for bill calculation, partial/mixed rejection, pending-attempt lock, webhook matching, cash verification, session close, and daily report

---

## STEP-BY-STEP TASKS

### CREATE supabase/migrations/0009_billing_and_payments.sql

- **IMPLEMENT**:
  - `ALTER TABLE payment_attempts ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'test_simulator', ADD COLUMN IF NOT EXISTS expires_at timestamptz, ADD COLUMN IF NOT EXISTS failure_reason text;`
  - Index `idx_payment_attempts_provider_id ON payment_attempts (provider_payment_id) WHERE provider_payment_id IS NOT NULL`.
  - Hardened `SECURITY DEFINER` `app.lookup_payment_attempt_by_provider_id(p_provider_payment_id text)` (`SET search_path = pg_catalog, public, app`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO app_api_user`) returning `(attempt_id, restaurant_id, bill_id, amount_paise, status)`.
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`
- **SATISFIES**: AC #3, #4

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS` entries: `BILLING_GUEST: "/api/billing"`, `BILLING_ADMIN: "/api/admin/billing"`, `PAYMENTS_ONLINE: "/api/payments/online"`, `PAYMENTS_RECONCILE: "/api/payments"`, `PAYMENTS_WEBHOOK: "/api/payments/webhook"`, `ADMIN_REPORTS_DAILY: "/api/admin/reports/daily"`.
  - Add `PaymentMethod = "cash" | "upi" | "card"`, `PaymentAttemptStatus = "pending" | "succeeded" | "failed" | "expired"`, `BillDto`, `PaymentAttemptDto`, `DailySalesReportDto`, and `"bill.paid"` to `RealtimeEventType`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/shared }`
- **SATISFIES**: AC #1, #2, #6

### CREATE apps/api/src/modules/billing/billing.service.ts & billing.routes.ts

- **IMPLEMENT**:
  - `BillingService`:
    - `recalculateAndGetBill(restaurantId, tableSessionId)`: Locks `table_sessions`, checks if `bills` has a `pending` online `payment_attempts` (if so, returns existing bill without modifying totals), otherwise sums `orders` where `status IN ('Accepted', 'Preparing', 'Ready', 'Served')` (excluding `Cancelled`, `Sent`, `Allergy check pending`), upserts `bills`, and returns `BillDto` with `attempts` and `gstNotice`.
    - `listAdminBills(restaurantId)`: Lists all bills with `tableNumber` and recent `payment_attempts`.
    - `getDailySalesReport(restaurantId, dateIso?)`: Aggregates `bills` where `status = 'paid'` for the day by `paid_method` (`cash`, `upi`, `card`), counts/sums `pending` and `failed` `payment_attempts` separately, and includes `notice: "external refunds not included"`.
  - `createBillingRouter`: `GET /api/billing` (guest), `GET /api/admin/billing` (admin), `GET /api/admin/reports/daily` (admin).
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2, #6

### CREATE apps/api/src/modules/payments/payment-gateway.adapter.ts, payments.service.ts, & payments.routes.ts

- **IMPLEMENT**:
  - `PaymentGatewayAdapter` + `TestPaymentSimulatorAdapter`: enforces `paymentMode === "test_only"`, generates `sim_pay_<uuid>`, verifies HMAC-SHA256 webhook signature, and supports simulated `succeeded`/`failed`/`expired` status checks.
  - `PaymentsService`:
    - `createOnlineAttempt(...)`: Rejects partial `amountPaise !== bill.totalPaise` or `method === "cash"` (`400`), rejects if `bill.status === "paid"` or a `pending` attempt exists (`409`), enforces idempotency key, creates `payment_attempts` (`pending`, `provider_payment_id`).
    - `verifyCashPayment(restaurantId, adminStaffId, billId, idempotencyKey)`: Rejects if `pending` online attempt exists or `bill.status === "paid"`, records `cash` `succeeded` attempt, and calls `finalizePaidBill(...)`.
    - `handleWebhook(rawBody, signature, payload)` & `reconcileAttempt(restaurantId, attemptId, simulatedOutcome?)`: Validates signature/gateway status, deduplicates `payment_webhook_events`, verifies exact `bill_id`, `amount_paise`, and `provider_payment_id`, marks `succeeded`/`failed`/`expired`, and on `succeeded` calls `finalizePaidBill(...)`.
    - `finalizePaidBill`: Updates `bills` (`status = 'paid'`, `paid_method`, `paid_at = now()`), closes `table_sessions` (`status = 'closed'`, `closed_at = now()`, `controller_revoked_at = now()`), sets `tables.status = 'Needs cleaning'`, writes `audit_events`, and emits `onBillPaid` post-commit.
  - Mount in `app.ts` (capturing `rawBody` on `/api/payments/webhook` in `express.json({ verify })` for signature verification) and wire `onBillPaid` in `RealtimeHub` (closes guest sockets with `4003` and broadcasts `bill.paid` to staff).
- **VALIDATE**: `npm run build --workspace=@restaurant/api; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/api }`
- **SATISFIES**: AC #2, #3, #4, #5, #7

### UPDATE apps/web/src/features/admin/billing/AdminOrdersCancelPanel.tsx & TableOrdersPanel.tsx

- **IMPLEMENT**:
  - Extend `AdminOrdersCancelPanel.tsx` (or add `AdminBillingDashboard.tsx` rendered on `/admin/billing`) with:
    - Open & Paid Bills list with `Verify Cash Payment` button, `Simulate Online Success / Failure` test controls (`paymentMode: "test_only"` notice), and `Reconcile` button.
    - Daily Collection Report card showing paid-bill count, cash/UPI/card gross totals, separate pending/failed counts, and `"external refunds not included"`.
  - Extend `TableOrdersPanel.tsx` with a Bill & Equal Split card (subtotal, GST, total, display-only split-by-N selector, and `Pay Full Bill (UPI / Card Test)` buttons).
- **VALIDATE**: `npm run build --workspace=@restaurant/web; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/web }`
- **SATISFIES**: AC #1, #2, #6, #7

### CREATE apps/api/src/modules/billing/billing.test.ts

- **IMPLEMENT**:
  - Test bill aggregation (accepted orders included, cancelled excluded).
  - Test partial/mixed payment rejection (`400`).
  - Test pending online attempt blocking concurrent attempts and order cancellation; retry after `failed`/`expired`.
  - Test webhook signature + exact amount/bill/provider_payment_id matching (mismatch rejected) and deduplication.
  - Test admin cash verification and `bill.paid` closing `table_sessions` + `tables.status = 'Needs cleaning'`.
  - Test daily collection report totals and `"external refunds not included"` label.
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
- **SATISFIES**: All ACs #1–#7

---

## ACCEPTANCE CRITERIA

- [ ] Bill includes accepted orders/add-ons and excludes cancelled orders; configured taxes/charges are visible.
- [ ] Equal split calculates display shares only; payment API rejects partial payments and mixed methods.
- [ ] While online payment is pending, other attempts and bill changes are blocked; failed/expired attempts permit retry or cash.
- [ ] Online payment is never manually marked paid; webhook/status check must match bill, exact amount, and provider payment ID. Cash is admin-verified.
- [ ] Full confirmed payment expires the table code and closes the bill/session for checkout.
- [ ] Admin reports paid-bill count and gross collections by cash/UPI/card, shows pending/failed separately, and labels `"external refunds not included"`.
- [ ] Test simulator adapter enforces `test_only` mode with zero live charges.
