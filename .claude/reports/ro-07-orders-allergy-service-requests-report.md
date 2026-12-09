# Implementation Report — RO-07 Order Acceptance, Cancellation, Allergy Holds, and Waiter Actions

**Plan**: `.claude/plans/ro-07-orders-allergy-service-requests.md`   **Branch**: none (git not yet initialized)   **Status**: COMPLETE

## Summary

Implemented waiter-only order acceptance (with no admin backup), allergy-hold gating and temporary allergy-data deletion safeguards (`Served`, `Cancelled`, closed session, and 24-hour sweep), pre-preparation order item edits (strictly blocked once `Preparing` starts), admin-only pre-preparation cancellation racing cleanly with `Start Preparing` and payment checks, and 120-second DB-backed escalating guest service requests.

## Tasks completed

- Migration → `supabase/migrations/0007_orders_and_service_requests.sql` (CREATE, applied to Supabase)
- Shared contracts → `packages/shared/src/index.ts` (UPDATE)
- Orders module → `apps/api/src/modules/orders/orders.service.ts`, `apps/api/src/modules/orders/orders.routes.ts` (CREATE)
- Service requests module → `apps/api/src/modules/service-requests/service-requests.service.ts`, `apps/api/src/modules/service-requests/service-requests.routes.ts` (CREATE)
- API wiring & background sweep → `apps/api/src/app.ts`, `apps/api/src/server.ts` (UPDATE)
- Frontend UIs → `apps/web/src/features/ordering/TableOrdersPanel.tsx`, `apps/web/src/app/table/orders/page.tsx`, `apps/web/src/features/waiter/WaiterOrdersPanel.tsx`, `apps/web/src/app/waiter/orders/page.tsx`, `apps/web/src/features/admin/billing/AdminOrdersCancelPanel.tsx`, `apps/web/src/app/admin/billing/page.tsx` (CREATE)
- Tests → `apps/api/src/modules/orders/orders.test.ts`, `apps/api/src/modules/service-requests/service-requests.test.ts` (CREATE)

## Tests added

- `orders.test.ts`: 3 tests covering allergy hold blocking direct acceptance, waiter-only allergy check & acceptance without copying allergy text to audits, pre-prep edit recalculating totals & flagging `kitchen_tickets.is_updated`, post-prep edit rejection (`PREPARATION_STARTED`), `allergy_declarations` deletion on `Served` and `Cancelled`, payment/prep-start blocking admin cancellation, and HTTP `403` role enforcement (`admin` cannot accept, `waiter` cannot cancel).
- `service-requests.test.ts`: 1 test covering 120s `escalate_at`, acknowledgement stopping escalation, restart recovery picking up overdue requests, and two concurrent sweeps escalating only once.

## Validation results

- `npm run db:migrate --workspace=@restaurant/api` — PASS (`0007_orders_and_service_requests.sql` applied)
- `npm run build` — PASS (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web` including `/table/orders`, `/waiter/orders`, `/admin/billing`)
- `npm run typecheck` — PASS (all 3 workspaces)
- `npm run test` — PASS (`2/2` in `@restaurant/shared`; `29/29` active tests in `@restaurant/api`)
- `node --env-file=apps/api/.env --test apps/api/dist/policies/rls-check.test.js` — PASS (`7/7`, 0 skipped)

## Deviations from the plan

- None.

## Issues encountered

- Initial `next build` in the Windows sandbox hit a transient `EPERM` on `mkdir`; re-running `npm run build` succeeded cleanly.
