# Feature: RO-09 — Build the shared kitchen screen and order timers

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-09), `restaurant-ordering-architecture-updated` (§§4–5), `supabase/migrations/0002_core_domain_tables.sql` (`kitchen_tickets`), `supabase/migrations/0007_orders_and_service_requests.sql` (`is_updated`), `apps/api/src/modules/orders/orders.service.ts`, `apps/api/src/modules/menu/menu.service.ts`, and `apps/api/src/realtime/realtime-hub.ts`.

All requirements are settled upstream by RO-09, Architecture §§4–5, and the existing `kitchen_tickets` schema; no open clarifying questions block implementation.

## Feature Description

Build the shared kitchen display screen (`K1`) and backend kitchen ticket state machine with server-persisted countdown timers, whole-ticket Start/Ready transitions, pre-prep cancellation acknowledgement, and live sold-out alerts:
- **Shared Kitchen Queue (`GET /api/kitchen/tickets`):**
  - Lists only waiter-accepted orders (`kitchen_tickets` created on `acceptOrder` / `recordAllergyCheckAndAccept`), ordered oldest first (`kt.created_at ASC`).
  - Includes active tickets (`queued`, `preparing`, `ready`) and unacknowledged cancelled tickets (`state = 'cancelled' AND cancel_acknowledged_at IS NULL`).
  - Each ticket displays table number, created timestamp, items, quantities, item notes, `isUpdated` badge (when waiter edited pre-prep), and active allergy warning (`allergyHold` boolean + `allergyDetails` while non-terminal).
- **Whole-Ticket State Machine & Server-Stored Timer (`apps/api/src/modules/kitchen/`):**
  - `POST /api/kitchen/tickets/:ticketId/start`: Atomically locks `kitchen_tickets` and `orders` (`FOR UPDATE`), verifies `state = 'queued'` and `orders.status = 'Accepted'`, computes `MAX(menu_items.prep_minutes)` across the ticket's items (defaulting to `10` if missing), sets `expected_ready_at = now() + (max_prep_minutes * interval '1 minute')`, transitions `kitchen_tickets.state` to `'preparing'` and `orders.status` to `'Preparing'`, and writes an `audit_events` row. Serializes cleanly against `OrdersService.cancelOrder` (which locks `kitchen_tickets ... FOR UPDATE` and rejects cancellation if `state !== 'queued'`).
  - `POST /api/kitchen/tickets/:ticketId/ready`: Transitions `preparing` → `ready` (`orders.status = 'Ready'`), emits `kitchen.ticket_ready` so waiter & guest screens update immediately.
  - `POST /api/kitchen/tickets/:ticketId/acknowledge-cancel`: Sets `cancel_acknowledged_at = now()` on a `cancelled` ticket so the `CANCELLED` alert clears from the active kitchen queue.
- **Sold-Out Alerts & Realtime Integration:**
  - Wire `MenuEventListener` (`onItemAvailabilityChanged`) from `MenuService.toggleItemAvailability` into `RealtimeHub` (`menu.availability_changed`) so marking a dish sold out updates the public menu and alerts `/waiter`, `/waiter/orders`, and `/kitchen` live.
  - Upgrade `/kitchen` (`KitchenShellPanel.tsx`) from the RO-08 placeholder into the full shared kitchen screen with live countdown timers derived from `expectedReadyAt` (surviving reloads/restarts), Start / Ready / Acknowledge Cancel actions, inline 86/sold-out quick drawer or link to `/kitchen/allergens`, and `<ConnectionStatusBanner />`.

## User Story

As a kitchen chef
I want a single shared kitchen screen with oldest-first accepted tickets, whole-ticket Start/Ready controls, server-persisted prep timers, and cancellation alerts
So that the kitchen cooks in the right order, never loses timer state on reload/restart, and never cooks a cancelled order.

## Problem Statement

Currently, `OrdersService` inserts `kitchen_tickets` rows on waiter acceptance and marks them `cancelled` on pre-prep cancellation, but there is no `kitchen` module, no API to list or advance `kitchen_tickets`, no `expected_ready_at` timer calculation, no cancellation acknowledgement endpoint, no realtime event for `menu.availability_changed`, and `/kitchen` only renders a minimal RO-08 placeholder.

## Solution Statement

Add a dedicated `apps/api/src/modules/kitchen/` module (`kitchen.service.ts` + `kitchen.routes.ts`) that manages `kitchen_tickets` transitions with `SELECT ... FOR UPDATE` serialization, server-computed `expected_ready_at`, and post-commit `KitchenEventListener` hooks wired to `RealtimeHub`. Extend `MenuService` with `onItemAvailabilityChanged` to broadcast `menu.availability_changed` to staff and guest sockets. Upgrade `KitchenShellPanel.tsx` to render the full K1 shared kitchen screen backed by `useRealtime` and `<ConnectionStatusBanner />`, and surface sold-out alerts on waiter screens.

## Out of Scope / Non-Goals

- Not included: Separate per-station kitchen screens (grill/bar/dessert) or per-item Start/Ready (Architecture §1 confirms one shared kitchen screen and whole-ticket Start/Ready).
- Not included: Bill calculation, payments, or table checkout (RO-10).
- Not changing: Waiter order acceptance (`POST /api/orders/:orderId/accept`) or admin cancellation (`POST /api/orders/:orderId/cancel`) semantics from RO-07.

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: Medium
**Primary Systems Affected**: `packages/shared/src/index.ts`, `apps/api/src/modules/kitchen/**`, `apps/api/src/modules/menu/menu.service.ts`, `apps/api/src/realtime/realtime-hub.ts`, `apps/api/src/app.ts`, `apps/web/src/features/kitchen/KitchenShellPanel.tsx`, `apps/web/src/features/waiter/WaiterOrdersPanel.tsx`, `apps/web/src/features/waiter/WaiterTablesPanel.tsx`
**Dependencies**: Existing PostgreSQL `kitchen_tickets`, `orders`, `order_items`, `menu_items`, `allergy_declarations`, and `RealtimeHub` (RO-08)

## Related Work

**Implements**: RO-09 (`restaurant-qr-ordering.md` lines 132–144)
**Back-references**:
- `.claude/plans/ro-07-orders-allergy-service-requests.md` - Why: creates `kitchen_tickets` on acceptance and serializes `cancelOrder` with `kitchen_tickets FOR UPDATE`
- `.claude/plans/ro-08-realtime-websockets-recovery.md` - Why: provides `RealtimeHub`, `RealtimeClient`, `useRealtime`, `<ConnectionStatusBanner />`, and `/kitchen` shell

---

## CONTEXT REFERENCES

### Relevant Codebase Files IMPORTANT: YOU MUST READ THESE FILES BEFORE IMPLEMENTING!

- `supabase/migrations/0002_core_domain_tables.sql` (lines 184–196) - Why: `kitchen_tickets` schema (`state`, `expected_ready_at`, `cancel_acknowledged_at`, `created_at`, `updated_at`)
- `supabase/migrations/0007_orders_and_service_requests.sql` (lines 41–42) - Why: `is_updated` column on `kitchen_tickets`
- `apps/api/src/modules/orders/orders.service.ts` (lines 268–365, 604–695) - Why: `acceptOrder`, `recordAllergyCheckAndAccept`, `cancelOrder` (`FOR UPDATE` serialization), and `OrderEventListener` pattern
- `apps/api/src/modules/menu/menu.service.ts` (lines 757–800) - Why: `toggleItemAvailability` where `onItemAvailabilityChanged` hook should fire
- `apps/api/src/realtime/realtime-hub.ts` (lines 285–440) - Why: `broadcast`, `getAppHooks`, and `RealtimeEventEnvelope` wiring
- `apps/api/src/app.ts` (lines 43–135) - Why: `AppDependencies` and router mounting
- `apps/web/src/features/kitchen/KitchenShellPanel.tsx` - Why: existing K1 shell to upgrade with full ticket queue, timers, and actions

### New Files to Create

- `apps/api/src/modules/kitchen/kitchen.service.ts` - `KitchenService` (`listTickets`, `startTicket`, `markTicketReady`, `acknowledgeCancelledTicket`)
- `apps/api/src/modules/kitchen/kitchen.routes.ts` - `createKitchenRouter` (`GET /api/kitchen/tickets`, `POST /api/kitchen/tickets/:ticketId/start`, `/ready`, `/acknowledge-cancel`)
- `apps/api/src/modules/kitchen/kitchen.test.ts` - Unit & race tests (`Start Preparing` vs `Admin Cancel`, timer calculation, oldest-first ordering, cancel acknowledgement, role enforcement)

### Patterns to Follow

**Error Handling & Tenant Transactions:**
- Mirror `OrdersService` (`apps/api/src/modules/orders/orders.service.ts`): define `KitchenServiceError(code, message, statusCode)`, wrap all DB work in `withTenantTransaction(this.pool, restaurantId, async (client) => ...)`, and emit post-commit events *after* `withTenantTransaction` resolves.
**Role Guards:**
- Mirror `apps/api/src/modules/menu/menu.routes.ts:44-46`: `requireStaffAuth(pool)` + `requireRole("kitchen", "admin")` for `GET /api/kitchen/tickets`, and `requireRole("kitchen")` for `start`, `ready`, and `acknowledge-cancel` mutations.

---

## STEP-BY-STEP TASKS

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS.KITCHEN_TICKETS: "/api/kitchen/tickets"`.
  - Add `KitchenTicketState = "queued" | "preparing" | "ready" | "cancelled"` and `KitchenTicketDto` (`id`, `restaurantId`, `orderId`, `tableSessionId`, `tableId`, `tableNumber`, `state`, `isUpdated`, `allergyHold`, `allergyDetails`, `expectedReadyAt`, `cancelAcknowledgedAt`, `createdAt`, `updatedAt`, `items: OrderItemDto[]`).
  - Add `"kitchen.ticket_started" | "kitchen.ticket_ready" | "kitchen.ticket_cancel_acknowledged" | "menu.availability_changed"` to `RealtimeEventType`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/shared }`
- **SATISFIES**: AC #1, #2, #3, #5, #6

### CREATE apps/api/src/modules/kitchen/kitchen.service.ts & kitchen.routes.ts

- **IMPLEMENT**:
  - `KitchenService`:
    - `listTickets(restaurantId)`: Queries `kitchen_tickets` joined with `orders`, `table_sessions`, `tables`, and `allergy_declarations` where `kt.state IN ('queued', 'preparing', 'ready') OR (kt.state = 'cancelled' AND kt.cancel_acknowledged_at IS NULL)`, ordered by `kt.created_at ASC`, with items loaded from `order_items`.
    - `startTicket(restaurantId, staffId, ticketId)`: Locks `kitchen_tickets` + `orders` (`FOR UPDATE`), checks `kt.state === 'queued'` and `o.status === 'Accepted'` (else 409 `INVALID_TICKET_STATE`), computes `maxPrepMinutes = COALESCE(MAX(mi.prep_minutes), 10)` from `order_items` joined with `menu_items`, updates `kitchen_tickets` (`state = 'preparing'`, `expected_ready_at = now() + ($2 || ' minutes')::interval`, `updated_at = now()`), updates `orders` (`status = 'Preparing'`, `updated_at = now()`), inserts `audit_events` (`kitchen.ticket_started`), returns updated `KitchenTicketDto`, and fires `onTicketStarted` post-commit.
    - `markTicketReady(restaurantId, staffId, ticketId)`: Locks `kitchen_tickets` + `orders` (`FOR UPDATE`), checks `kt.state === 'preparing'` (else 409), updates `kitchen_tickets` (`state = 'ready'`, `updated_at = now()`) and `orders` (`status = 'Ready'`, `updated_at = now()`), inserts `audit_events` (`kitchen.ticket_ready`), and fires `onTicketReady` post-commit.
    - `acknowledgeCancelledTicket(restaurantId, staffId, ticketId)`: Locks `kitchen_tickets` (`FOR UPDATE`), checks `kt.state === 'cancelled'` (else 409), sets `cancel_acknowledged_at = now(), updated_at = now()`, inserts `audit_events` (`kitchen.ticket_cancel_acknowledged`), and fires `onTicketCancelAcknowledged` post-commit.
  - `createKitchenRouter(pool, kitchenService)`:
    - `GET /api/kitchen/tickets` (`staffAuth`, `kitchenOrAdmin`)
    - `POST /api/kitchen/tickets/:ticketId/start` (`staffAuth`, `kitchenOnly`)
    - `POST /api/kitchen/tickets/:ticketId/ready` (`staffAuth`, `kitchenOnly`)
    - `POST /api/kitchen/tickets/:ticketId/acknowledge-cancel` (`staffAuth`, `kitchenOnly`)
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2, #3, #4, #5

### UPDATE apps/api/src/modules/menu/menu.service.ts, realtime-hub.ts, app.ts, & server.ts

- **IMPLEMENT**:
  - Add `MenuEventListener` (`onItemAvailabilityChanged?: (event: { restaurantId: string; itemId: string; nameEn: string; isAvailable: boolean }) => void | Promise<void>`) to `MenuService` and emit it post-commit in `toggleItemAvailability`.
  - Add `kitchenEvents?: KitchenEventListener` and `menuEvents?: MenuEventListener` to `AppDependencies` in `app.ts`, mount `createKitchenRouter`, and pass `deps.menuEvents` to `MenuService`.
  - Wire `kitchenEvents` (`kitchen.ticket_started`, `kitchen.ticket_ready`, `kitchen.ticket_cancel_acknowledged`) and `menuEvents` (`menu.availability_changed`) in `RealtimeHub.getAppHooks()` (broadcasting to all restaurant staff, and `kitchen.ticket_started`/`kitchen.ticket_ready` also to matching guest `tableSessionId`, and `menu.availability_changed` to all restaurant clients).
- **VALIDATE**: `npm run build --workspace=@restaurant/api; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/api }`
- **SATISFIES**: AC #4, #6

### UPDATE apps/web/src/features/kitchen/KitchenShellPanel.tsx & Waiter Sold-Out Alerts

- **IMPLEMENT**:
  - Upgrade `KitchenShellPanel.tsx` into the full shared kitchen screen:
    - Fetches `GET /api/kitchen/tickets` via `useRealtime({ actorType: "staff", ... })` and renders `<ConnectionStatusBanner state={realtimeState} />`.
    - Displays tickets oldest-first with table number, `createdAt` time, `UPDATED` badge if `isUpdated`, active `ALLERGY` warning badge + details if `allergyHold`, item list with quantities & notes, and live 1-second `setInterval` countdown derived from `expectedReadyAt` (e.g. `12m 30s` or `OVERDUE +1m 10s`), so page reloads/restarts never reset the timer.
    - Action buttons: `Start Preparing` (`queued`), `Mark Ready` (`preparing`), and prominent `CANCELLED` alert banner + `Acknowledge Cancel` button (`cancelled`).
    - Link/shortcut to `/kitchen/allergens` for 86/sold-out & allergen verification.
  - In `WaiterOrdersPanel.tsx` and `WaiterTablesPanel.tsx`, listen for `menu.availability_changed` events in `useRealtime` and show a dismissible sold-out alert notice (e.g. `"Item marked sold out: <nameEn>"`).
- **VALIDATE**: `npm run build --workspace=@restaurant/web; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/web }`
- **SATISFIES**: AC #1, #2, #3, #4, #5, #6

### CREATE apps/api/src/modules/kitchen/kitchen.test.ts

- **IMPLEMENT**:
  - Test `listTickets` ordering (oldest first) and filtering (active + unacknowledged cancelled only).
  - Test `startTicket` longest-item prep-time calculation (`MAX(prep_minutes)`) and server-stored `expected_ready_at`.
  - Test `Start Preparing` vs `Admin Cancel` race/serialization (`startTicket` blocks subsequent `cancelOrder` with `CANCELLATION_BLOCKED_PREP_STARTED`; `cancelOrder` blocks subsequent `startTicket` with `INVALID_TICKET_STATE`).
  - Test `markTicketReady` (`preparing` → `ready`) and `acknowledgeCancelledTicket`.
  - Test HTTP role enforcement (`kitchen` allowed, `waiter`/`guest` receive `403`/`401`).
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
- **SATISFIES**: All ACs #1–#6

---

## ACCEPTANCE CRITERIA

- [ ] Only waiter-accepted orders appear in the kitchen queue, oldest first.
- [ ] Ticket shows table, time, items, quantities, notes, and active allergy warning.
- [ ] Start and Ready apply to the whole ticket; timer uses the longest item prep time and server-stored `expectedReadyAt`.
- [ ] Restart/reload does not reset the timer; browser recovers current ticket state via snapshot + live updates.
- [ ] Cancelled ticket stays marked `CANCELLED` with an alert until chef acknowledges it.
- [ ] Sold-out action updates the menu and alerts waiter; connection loss is visible via `<ConnectionStatusBanner />`.
- [ ] `npm run build`, `npm run typecheck`, and `npm run test` pass with zero errors.
