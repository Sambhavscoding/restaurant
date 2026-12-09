# Implementation Report — RO-05 Single-Controller Delta & RO-06 Tap-to-Order Menu and Controller Cart

**Plans**: `.claude/plans/ro-05-table-sessions-qr-join.md`, `.claude/plans/ro-06-tap-menu-shared-cart.md`   **Branch**: none (git not yet initialized)   **Status**: COMPLETE

## Summary

Applied the single-controller table change across RO-05 (storing `controller_token_hash` and 10-minute `control_claim_expires_at` windows directly on `table_sessions`, deprecating `cart_members` with a static guard) and implemented RO-06 (controller-only multilingual tap-to-order menu `/table/menu`, concurrency-safe table cart `/table/cart` with `expectedVersion` / `409 CART_VERSION_CONFLICT`, configurable outlet GST in basis points, server-stored single-use `cart_proposals`, waiter/admin unsent item override, and atomic idempotent `submitCart` calling `MenuService.assertItemsAvailable`).

## Tasks completed

- Migration → `supabase/migrations/0006_single_controller_and_carts.sql` (CREATE, applied to Supabase)
- Shared contracts → `packages/shared/src/index.ts` (UPDATE)
- RO-05 single-controller updates → `apps/api/src/modules/setup/setup.service.ts`, `apps/api/src/modules/setup/setup.routes.ts`, `apps/api/src/middleware/guest-auth.middleware.ts`, `apps/api/src/modules/guest-sessions/guest-join.service.ts`, `apps/api/src/modules/guest-sessions/guest-join.routes.ts`, `apps/api/src/modules/tables/table-sessions.service.ts`, `apps/api/src/modules/tables/tables.routes.ts` (UPDATE)
- RO-06 carts backend → `apps/api/src/modules/carts/carts.service.ts`, `apps/api/src/modules/carts/carts.routes.ts` (CREATE); `apps/api/src/app.ts` (UPDATE)
- Frontend UIs → `apps/web/src/features/admin/setup/AdminTablesPanel.tsx`, `apps/web/src/features/guest-join/GuestJoinCard.tsx`, `apps/web/src/features/waiter/WaiterTablesPanel.tsx` (UPDATE); `apps/web/src/features/ordering/TapMenuPanel.tsx`, `apps/web/src/app/table/menu/page.tsx`, `apps/web/src/features/ordering/TableCartPanel.tsx`, `apps/web/src/app/table/cart/page.tsx` (CREATE)
- Tests → `apps/api/src/modules/tables/table-sessions.test.ts`, `apps/api/src/modules/guest-sessions/guest-join.test.ts` (UPDATE); `apps/api/src/modules/carts/carts.test.ts` (CREATE)

## Tests added / updated

- `table-sessions.test.ts`: Single-controller transfer, payment-pending block, replacement code collision uniqueness, table move keeping control, and cleaning.
- `guest-join.test.ts`: Concurrent two-phone join race (first wins, second receives `TABLE_ALREADY_CONTROLLED`), 10-min handover updating `primaryDinerChanged`, 5/15 lockouts, and HTTP cookie surviving table move + `CONTROLLER_TRANSFERRED` message on revocation.
- `carts.test.ts`: `expectedVersion` `409 CART_VERSION_CONFLICT`, configurable 0%/5% GST bill-level rounding, waiter override + audit log, idempotent submit + add-on batching, `assertItemsAvailable` blocking sold-out items, single-use `applyProposal`, allergy-held order (`Allergy check pending`, 0 kitchen tickets), and static check asserting `cart_members` is never referenced in `apps/api/src`.

## Validation results

- `npm run db:migrate --workspace=@restaurant/api` — PASS (`0006_single_controller_and_carts.sql` applied)
- `npm run build` — PASS (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web` including `/join`, `/waiter`, `/table/menu`, `/table/cart`)
- `npm run typecheck` — PASS (all 3 workspaces)
- `npm run test` — PASS (`2/2` in `@restaurant/shared`; `25/25` active tests in `@restaurant/api`)
- `node --env-file=apps/api/.env --test apps/api/dist/policies/rls-check.test.js` — PASS (`7/7`, 0 skipped)

## Deviations from the plan

- None.

## Issues encountered

- None.
