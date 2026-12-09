# Implementation Report — RO-08: Authenticated Live Updates & Reconnect Recovery

**Plan**: `.claude/plans/ro-08-realtime-websockets-recovery.md`   **Branch**: `N/A (not a git repository)`   **Status**: COMPLETE

## Summary
Implemented authenticated WebSocket live updates using single-use 60-second SHA-256-hashed tickets (`POST /api/ws-tickets`, `0008_ws_tickets.sql`), an HTTP-attached `RealtimeHub` (`ws`) with `Origin` validation, 5-second first-message auth timeout, 25-second ping/pong heartbeat, per-socket session expiry timers, 5-minute batched session re-checks (`app.check_active_ws_sessions`), and post-commit domain event broadcasts. On the frontend, implemented `RealtimeClient` with snapshot-buffering recovery, 30s-capped exponential backoff with jitter, 10s disconnected polling, `online`/`visibilitychange` refresh, revocation handling (`4001`/`4003`), and an accessible `<ConnectionStatusBanner />` wired across `/waiter`, `/waiter/orders`, `/table/menu`, `/table/cart`, `/table/orders`, `/admin/billing`, and `/kitchen`.

## Tasks completed
- Install `ws` & `@types/ws` → `apps/api/package.json` (UPDATE)
- Create WS tickets migration → `supabase/migrations/0008_ws_tickets.sql` (CREATE, applied via `db:migrate`)
- Update shared contracts → `packages/shared/src/index.ts`, `packages/shared/package.json` (UPDATE)
- Populate `sessionId` on staff session → `apps/api/src/middleware/staff-auth.middleware.ts` (UPDATE)
- Create ticket service & routes → `apps/api/src/modules/ws-tickets/ws-tickets.service.ts`, `apps/api/src/modules/ws-tickets/ws-tickets.routes.ts`, `apps/api/src/app.ts` (CREATE/UPDATE)
- Create `RealtimeHub` & wire server → `apps/api/src/realtime/realtime-hub.ts`, `apps/api/src/server.ts` (CREATE/UPDATE)
- Create `RealtimeClient`, `useRealtime`, `<ConnectionStatusBanner />`, & wire pages → `apps/web/src/lib/realtime/realtime-client.ts`, `apps/web/src/lib/realtime/useRealtime.ts`, `apps/web/src/components/ConnectionStatusBanner.tsx`, `apps/web/src/app/kitchen/page.tsx`, `apps/web/src/features/kitchen/KitchenShellPanel.tsx`, `apps/web/src/features/waiter/WaiterTablesPanel.tsx`, `apps/web/src/features/waiter/WaiterOrdersPanel.tsx`, `apps/web/src/features/ordering/TapMenuPanel.tsx`, `apps/web/src/features/ordering/TableCartPanel.tsx`, `apps/web/src/features/ordering/TableOrdersPanel.tsx`, `apps/web/src/features/admin/billing/AdminOrdersCancelPanel.tsx` (CREATE/UPDATE)
- Add unit/integration tests → `apps/api/src/realtime/realtime.test.ts`, `apps/web/src/lib/realtime/realtime-client.test.ts`, `apps/web/package.json`, `package.json` (CREATE/UPDATE)

## Tests added
- `apps/api/src/realtime/realtime.test.ts`: 2 test suites covering concurrent single-use ticket consumption, expiry, reuse, revoked session, per-actor rate limit (20/min), `Origin` check, 5s unauth timeout, URL `?ticket=` ignored, tenant/actor event scoping, `table.moved` scope update without disconnect, and batched 5-min `runSessionRecheck` closing revoked sockets.
- `apps/web/src/lib/realtime/realtime-client.test.ts`: 3 test suites (using `node:test` fake timers) covering 30s-capped exponential backoff + jitter, buffering events between subscribe & snapshot, deduplicating/ignoring stale versions, server restart recovery, and stopping on `4001`/`4003` revocation with actor-specific messages.

## Validation results
- `npm run db:migrate --workspace=@restaurant/api`: PASS (`0008_ws_tickets.sql` applied)
- `npm run build` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run typecheck` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run test`:
  - `@restaurant/shared`: 2/2 PASS
  - `@restaurant/api`: 31/31 non-skipped PASS (1 skipped: `live Supabase RLS check` when `SUPABASE_DB_URL` is unset in test run)
  - `@restaurant/web`: 3/3 PASS

## Deviations from the plan
- Created `apps/web/src/app/kitchen/page.tsx` + `KitchenShellPanel.tsx` because `/kitchen` did not yet exist (only `/kitchen/allergens` existed), fulfilling the `/kitchen (K1 shell)` wiring requirement.
- Added `"default": "./dist/index.js"` to `packages/shared/package.json` `exports` and a `"test"` script to `apps/web/package.json` (and root `package.json`) so `tsx --test` can run `realtime-client.test.ts` cleanly.
- Workspace is not a git repository, so changes were implemented directly on the workspace without creating a feature branch.

## Issues encountered
- Initial sandboxed `npm run build --workspace=@restaurant/web` hit transient Windows `EPERM: operation not permitted, mkdir` in `.next` and `npm run test` required `BypassSandbox: true` for loopback `127.0.0.1` HTTP/WebSocket test connections. Both succeeded cleanly on re-run.
