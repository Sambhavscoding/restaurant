# Feature: RO-07 — Add order acceptance, cancellation, allergy holds, and waiter actions

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-07), `restaurant-ordering-architecture-updated` (§§5–6, §8), `0002_core_domain_tables.sql`, and the RO-05/RO-06 codebase.

## Feature Description

Turn submitted cart batches (`orders`) into waiter-accepted kitchen tickets, enforce allergy holds and temporary allergy-data deletion, enforce admin-only pre-preparation cancellation, and implement guest service requests with 120-second DB-backed escalation:
- **Waiter-Only Order Acceptance (`/waiter/orders`, `POST /api/orders/:orderId/accept`, `POST /api/orders/:orderId/allergy-check`):**
  - Only a `waiter` assigned to the table can accept an order (admin has NO acceptance backup).
  - Orders with `allergy_hold = true` (`'Allergy check pending'`) cannot reach the kitchen until the assigned waiter records the customer & kitchen check (`allergy_checked_by`, `allergy_checked_at`), creating the `kitchen_tickets` row (`state = 'queued'`) and moving `orders.status` to `'Accepted'`.
- **Pre-Preparation Edits (Strict Post-Prep Lock):**
  - Assigned waiter (or admin) can add/update/remove items while `status IN ('Sent', 'Allergy check pending', 'Accepted')`, locking `orders` `FOR UPDATE` (racing cleanly with `Start Preparing`), recalculating server-side totals & bill-level GST, keeping `allergy_hold` intact, flagging `kitchen_tickets.is_updated = true`, and logging `audit_events`.
  - All item edits are strictly blocked once `status IN ('Preparing', 'Ready', 'Served', 'Cancelled')` (new items use a new order).
- **Admin-Only Pre-Preparation Cancellation (`POST /api/orders/:orderId/cancel`):**
  - `admin` only, requires `reason`.
  - Serializes with `Start Preparing` (`FOR UPDATE` on `orders` + `kitchen_tickets`) and checks `payment_attempts` (blocked if any `'succeeded'` or `'pending'` attempt exists on the session's bill).
  - Allowed only before preparation starts (`status IN ('Sent', 'Allergy check pending', 'Accepted')`). Blocked reason is revealed to admin only.
  - Marks `orders.status = 'Cancelled'` and `kitchen_tickets.state = 'cancelled'` (alerting kitchen until `cancel_acknowledged_at`), deletes `allergy_declarations`, and writes `audit_events`.
- **Temporary Allergy Data Safeguards:**
  - `allergy_declarations` is read live for waiter/kitchen while active and never copied to `kitchen_tickets`, `audit_events`, logs, or analytics.
  - Deleted in the same transaction when the order becomes `'Served'` or `'Cancelled'`, when the session closes/is paid, and by a 24-hour cleanup sweep.
  - Restored allergy-held orders remain out of the kitchen until the waiter records a fresh check.
- **Service Requests & 120s Escalation (`POST /api/service-requests`, `/waiter`, `/table/orders`):**
  - Controller submits `call_waiter`, `water`, `tissues`, `cutlery`, or `cleaning`.
  - Sets `escalate_at = now() + service_escalation_seconds` (configurable per outlet, default `120` seconds).
  - Conditional atomic escalation (`UPDATE ... WHERE status = 'open' AND acknowledged_at IS NULL AND escalated_at IS NULL AND escalate_at <= now()`) runs via a 20s DB sweep AND on-read when `/waiter` loads. Moving a table does not reset `escalate_at`. Waiter acknowledgement stops escalation.

## User Story

As a waiter, kitchen staff member, admin, and controlling guest
I want waiter-gated order acceptance, allergy holds with automatic deletion, race-safe pre-prep cancellations, and 2-minute escalating service calls
So that the kitchen never cooks unverified allergy orders, cancellations never race preparation or payments, and no guest call is missed.

## Out of Scope / Non-Goals

- Not included: Live WebSocket push delivery (deferred to **RO-08**; RO-07 exposes `OrderEventListener` and `ServiceRequestEventListener` hooks and uses 5s UI polling).
- Not included: Full Kitchen Display System timers and preparation transitions (`Start Preparing`, `Ready`, `Served` — deferred to **RO-09/RO-09 KDS**; RO-07 provides the `markServed` / `transitionToPreparing` atomic guard seam for tests and KDS).
- Not included: Full billing & payment gateway flows (deferred to **RO-10**; RO-07 checks `bills`/`payment_attempts` for blocking cancellations).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0007_orders_and_service_requests.sql`, `packages/shared/src/index.ts`, `apps/api/src/modules/orders/**`, `apps/api/src/modules/service-requests/**`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/web/src/app/table/orders/**`, `apps/web/src/app/waiter/orders/**`, `apps/web/src/app/admin/billing/**`

---

## STEP-BY-STEP TASKS

### CREATE supabase/migrations/0007_orders_and_service_requests.sql

- **IMPLEMENT**:
  - `ALTER TABLE outlets ADD COLUMN IF NOT EXISTS service_escalation_seconds integer NOT NULL DEFAULT 120 CHECK (service_escalation_seconds >= 30 AND service_escalation_seconds <= 900);`
  - `ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz, ADD COLUMN IF NOT EXISTS acknowledged_by uuid, ADD COLUMN IF NOT EXISTS escalated_at timestamptz, ADD COLUMN IF NOT EXISTS resolved_by uuid;` (with FKs to `staff_memberships`).
  - `CREATE INDEX IF NOT EXISTS idx_service_requests_due_escalation ON service_requests (status, escalate_at) WHERE status = 'open' AND acknowledged_at IS NULL AND escalated_at IS NULL;`
  - `ALTER TABLE kitchen_tickets ADD COLUMN IF NOT EXISTS is_updated boolean NOT NULL DEFAULT false;`
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS`: `ORDERS_GUEST`, `ORDERS_WAITER`, `ORDERS_ADMIN`, `SERVICE_REQUESTS_GUEST`, `SERVICE_REQUESTS_STAFF`.
  - Add DTOs: `WaiterOrderDto` (includes `allergyDetails: string | null`), `ServiceRequestType`, `ServiceRequestDto`, `CreateServiceRequestInput`, `AcceptOrderRequest`, `AllergyCheckRequest`, `CancelOrderRequest`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared && npm run typecheck --workspace=@restaurant/shared`

### CREATE apps/api/src/modules/orders/orders.service.ts & orders.routes.ts

- **IMPLEMENT**:
  - `acceptOrder`, `recordAllergyCheckAndAccept`, `editOrderItem`, `cancelOrder`, `cleanupExpiredAllergies`, `listGuestOrders`, `listStaffOrders`.
  - Enforce `requireRole("waiter")` ONLY for `accept` / `allergy-check`, `requireRole("admin")` ONLY for `cancel`, and `FOR UPDATE` locking on `orders` + `kitchen_tickets`.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`

### CREATE apps/api/src/modules/service-requests/service-requests.service.ts & service-requests.routes.ts & UPDATE app.ts / server.ts

- **IMPLEMENT**:
  - `createRequest`, `acknowledgeRequest`, `resolveRequest`, `listStaffRequests` (runs on-read escalation check first), `sweepDueEscalations` (atomic conditional `UPDATE`).
  - Mount in `app.ts` and start 20-second sweep interval in `server.ts` (calling `sweepDueEscalations` + `cleanupExpiredAllergies`).
- **VALIDATE**: `npm run build --workspace=@restaurant/api && npm run typecheck --workspace=@restaurant/api`

### CREATE Frontend `/table/orders`, `/waiter/orders`, `/admin/billing`

- **IMPLEMENT**:
  - `apps/web/src/app/table/orders/page.tsx` (`G4`): live order list + quick service-request buttons + 5s polling.
  - `apps/web/src/app/waiter/orders/page.tsx` (`W2`): order acceptance, allergy-check modal/button, pre-prep item edit, and escalated service requests.
  - `apps/web/src/app/admin/billing/page.tsx` (`A3` cancellation slice): order list + Cancel Order with reason & admin-only blocked reason display.
- **VALIDATE**: `npm run build --workspace=@restaurant/web && npm run typecheck --workspace=@restaurant/web`

### CREATE apps/api/src/modules/orders/orders.test.ts & service-requests.test.ts

- **IMPLEMENT**:
  - Waiter-only acceptance (`403` for admin), allergy hold blocking kitchen ticket until check recorded, deletion of `allergy_declarations` on `Served`, `Cancelled`, session close, and >24h sweep.
  - Concurrent `Start Preparing` vs admin `cancelOrder` (first wins, blocked reason revealed to admin only), payment blocking cancellation, pre-prep waiter edit vs post-prep block.
  - Service request escalation: restart recovery picking up overdue requests, two concurrent sweeps escalating only once, acknowledgement before deadline stopping escalation, table move preserving `escalate_at`.
- **VALIDATE**: `npm run build && npm run typecheck && npm run test`

## OPEN QUESTIONS / ASSUMPTIONS

- (none — all RO-07 decisions settled; post-prep item edits are strictly blocked.)
