# Feature: RO-08 — Implement authenticated live updates and recovery on reconnect

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-08), `restaurant-ordering-architecture-updated` (§2 WebSocket tickets, §5 Real-time behavior and recovery), `apps/web/src/lib/env.ts`, and the RO-03–RO-07 event hooks.

## Feature Description

Implement authenticated backend WebSockets (`ws`) with single-use 60-second tickets, post-commit event broadcasts, batched session re-checks, and a resilient frontend `RealtimeClient` with snapshot recovery and accessible status banners:
- **Single-Use WebSocket Tickets (`POST /api/ws-tickets`, `0008_ws_tickets.sql`):**
  - Issues a random 32-byte ticket over authenticated HTTPS (staff or controller guest session), storing only its SHA-256 hash bound to `actor_type`, `restaurant_id`, `role`, `staff_session_id` / `table_session_id`, `table_id`, and 60s `expires_at`.
  - Rate-limited at 20/min per actor and a looser 120/min per IP (for shared restaurant Wi-Fi). Tickets are never logged or placed in URLs.
  - Consumed atomically via hardened `SECURITY DEFINER` `app.consume_ws_ticket(p_token_hash)` (`SET search_path = pg_catalog, public, app`, schema-qualified tables, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO app_api_user`), returning the same generic error for expired, used, unknown, or revoked tickets.
- **WebSocket Hub (`apps/api/src/realtime/realtime-hub.ts`):**
  - Validates `Origin` on upgrade, sends zero events before first-message auth, and closes unauthenticated sockets after 5 seconds.
  - Subscribes to post-commit hooks (`onSessionsRevoked`, `onGuestsDisconnected`, `onTableMoved`, `onCodeReplaced`, `onCartUpdated`, `onOrderSubmitted`, `onOrderAccepted`, `onOrderUpdated`, `onOrderCancelled`, `onOrderServed`, `onServiceRequestCreated`, `onServiceRequestEscalated`, `onServiceRequestResolved`).
  - 25-second ping/pong heartbeat (closes after 2 missed pongs), per-socket `sessionExpiresAt` close timer, and a 5-minute batched session re-check (`app.check_active_ws_sessions`) as a backstop across restarts/instances.
- **Frontend `RealtimeClient` & `<ConnectionStatusBanner />` (`apps/web/src/lib/realtime/`):**
  - One connection per browser tab; fetches a fresh ticket on every connect/reconnect; sends `{ type: "auth", ticket }` as first message.
  - Order of recovery: subscribe -> buffer events -> fetch HTTP snapshot -> apply only newer versions (ignoring duplicates and stale versions).
  - Exponential backoff with jitter capped at 30 seconds; 10-second fallback polling while disconnected; `online` and `visibilitychange` refresh.
  - Stops reconnecting on auth revocation (`4001`/`4003`), displaying `"Control was transferred. Please ask the waiter."` (guest) or `"Please sign in again."` (staff).
  - Accessible `aria-live="polite"` `<ConnectionStatusBanner />` wired into `/waiter`, `/waiter/orders`, `/table/menu`, `/table/cart`, `/table/orders`, `/admin/billing`, and `/kitchen` (`K1` shell).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0008_ws_tickets.sql`, `apps/api/package.json`, `apps/api/src/modules/ws-tickets/**`, `apps/api/src/realtime/**`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/web/src/lib/realtime/**`, guest/waiter/admin/kitchen pages
**Dependencies**: `ws`, `@types/ws` in `@restaurant/api`

---

## STEP-BY-STEP TASKS

### INSTALL `ws` & `@types/ws` in `@restaurant/api`

- **IMPLEMENT**: `npm install ws @types/ws --workspace=@restaurant/api` (with `BypassSandbox: true` if network needed).
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`

### CREATE supabase/migrations/0008_ws_tickets.sql

- **IMPLEMENT**:
  - `ws_tickets` table with `FORCE ROW LEVEL SECURITY` and `tenant_isolation` policy.
  - Hardened `SECURITY DEFINER` `app.consume_ws_ticket(p_token_hash text)` (`SET search_path = pg_catalog, public, app`, schema-qualified tables, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO app_api_user`).
  - `app.check_active_ws_sessions(p_staff_session_ids uuid[], p_table_session_ids uuid[])` for batched 5-minute re-checks.
  - `app.cleanup_expired_ws_tickets()` for periodic cleanup of used/expired tickets.
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS.WS_TICKETS: "/api/ws-tickets"`.
  - Add `WsTicketResponse`, `RealtimeEventEnvelope`, `RealtimeEventType`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared && npm run typecheck --workspace=@restaurant/shared`

### CREATE apps/api/src/modules/ws-tickets/ws-tickets.service.ts & ws-tickets.routes.ts

- **IMPLEMENT**:
  - CSPRNG 32-byte ticket, SHA-256 hash stored, 60s expiry, 20/min per-actor + 120/min per-IP rate limits, never logs tickets.
  - Route accepts either `requireStaffAuth` or `requireGuestAuth` and mounts in `app.ts`.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`

### CREATE apps/api/src/realtime/realtime-hub.ts & UPDATE server.ts

- **IMPLEMENT**:
  - `RealtimeHub` attaching `WebSocketServer({ noServer: true })` to HTTP server; `Origin` check; 5s auth timeout; first-message auth; 25s heartbeat (2 missed pongs -> close); per-socket expiry timer; 5-min batched `app.check_active_ws_sessions` sweep; hooks wired in `server.ts`.
- **VALIDATE**: `npm run build --workspace=@restaurant/api && npm run typecheck --workspace=@restaurant/api`

### CREATE apps/web/src/lib/realtime/realtime-client.ts & ConnectionStatusBanner.tsx & wire screens

- **IMPLEMENT**:
  - `RealtimeClient` with single-tab socket management, buffer -> snapshot -> apply newer versions, 30s capped exponential backoff + jitter, 10s disconnected polling, `online`/`visibilitychange` refresh, and stop-on-revocation messages.
  - `<ConnectionStatusBanner />` with `aria-live="polite"`.
  - Wire into `/waiter`, `/waiter/orders`, `/table/menu`, `/table/cart`, `/table/orders`, `/admin/billing`, and `/kitchen` (`K1` shell).
- **VALIDATE**: `npm run build --workspace=@restaurant/web && npm run typecheck --workspace=@restaurant/web`

### CREATE apps/api/src/realtime/realtime.test.ts & apps/web/src/lib/realtime/realtime-client.test.ts

- **IMPLEMENT**:
  - Backend tests: two simultaneous consumes (one wins), expired, reused, revoked session, wrong restaurant, different actor type, 5s unauth timeout, URL ticket ignored, batched 5-min re-check closing revoked socket with hook skipped, table move updating scope without disconnect.
  - Client tests (fake timers): backoff+jitter capping at 30s, missed event between subscribe & snapshot, duplicate event, stale version, server restart recovery.
- **VALIDATE**: `npm run build && npm run typecheck && npm run test`
