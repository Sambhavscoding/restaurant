# Implementation Report — RO-09: Shared Kitchen Screen & Order Timers

**Plan**: `.claude/plans/ro-09-shared-kitchen-screen.md`   **Branch**: `N/A (not a git repository)`   **Status**: COMPLETE

## Summary
Implemented the shared kitchen queue backend (`KitchenService` and `createKitchenRouter`), server-stored countdown timers (`expected_ready_at` computed from `MAX(menu_items.prep_minutes)`), whole-ticket `Start Preparing` / `Mark Ready` / `Acknowledge Cancel` transitions, `MenuService` availability-change realtime broadcasts (`menu.availability_changed`), and the full K1 shared kitchen screen (`KitchenShellPanel.tsx`) with live countdowns and waiter sold-out alerts.

## Tasks completed
- Update shared contracts → `packages/shared/src/index.ts` (UPDATE)
- Create kitchen module → `apps/api/src/modules/kitchen/kitchen.service.ts`, `apps/api/src/modules/kitchen/kitchen.routes.ts` (CREATE)
- Wire `MenuService`, `RealtimeHub`, and `app.ts` → `apps/api/src/modules/menu/menu.service.ts`, `apps/api/src/realtime/realtime-hub.ts`, `apps/api/src/app.ts` (UPDATE)
- Upgrade K1 screen & waiter alerts → `apps/web/src/features/kitchen/KitchenShellPanel.tsx`, `apps/web/src/features/waiter/WaiterOrdersPanel.tsx`, `apps/web/src/features/waiter/WaiterTablesPanel.tsx` (UPDATE)
- Add kitchen tests → `apps/api/src/modules/kitchen/kitchen.test.ts` (CREATE)

## Tests added
- `apps/api/src/modules/kitchen/kitchen.test.ts`: 2 test suites covering oldest-first queue ordering, active allergy warnings & `isUpdated` flag, longest-item `expectedReadyAt` calculation, `Start Preparing` vs `Admin Cancel` serialization (`CANCELLATION_BLOCKED_PREP_STARTED` / `INVALID_TICKET_STATE`), `Mark Ready`, `Acknowledge Cancel` clearing cancelled tickets from the active queue, and HTTP role enforcement (`kitchen`, `admin`, `waiter`).

## Validation results
- `npm run build` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run typecheck` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run test`:
  - `@restaurant/shared`: 2/2 PASS
  - `@restaurant/api`: 33/33 non-skipped PASS (1 skipped: `live Supabase RLS check` when `SUPABASE_DB_URL` is unset in test run)
  - `@restaurant/web`: 3/3 PASS

## Deviations from the plan
- None.

## Issues encountered
- `npm run test` ran with `BypassSandbox: true` because HTTP/WebSocket tests bind ephemeral `127.0.0.1` ports blocked by the Windows sandbox.
