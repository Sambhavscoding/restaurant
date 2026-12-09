# Implementation Report — RO-10: Bill Calculation, Full-Bill Payments & Sales Reports

**Plan**: `.claude/plans/ro-10-billing-payments-reports.md`   **Branch**: `N/A (not a git repository)`   **Status**: COMPLETE

## Summary
Implemented full-bill calculation (`BillingService`), display-only equal split, single-method full-bill payments (`PaymentsService` with `PaymentGatewayAdapter` and `TestPaymentSimulatorAdapter` in `test_only` mode), raw-body HMAC webhook verification with deduplication, gateway status reconciliation, admin-verified cash settlement, automatic table-session checkout closure (`bill.paid` + guest WS disconnect), and daily admin collection reports.

## Tasks completed
- Create billing/payments migration → `supabase/migrations/0009_billing_and_payments.sql` (CREATE, applied via `db:migrate`)
- Update shared contracts → `packages/shared/src/index.ts` (UPDATE)
- Create billing module → `apps/api/src/modules/billing/billing.service.ts`, `apps/api/src/modules/billing/billing.routes.ts` (CREATE)
- Create payments module & wire app/hub → `apps/api/src/modules/payments/payment-gateway.adapter.ts`, `apps/api/src/modules/payments/payments.service.ts`, `apps/api/src/modules/payments/payments.routes.ts`, `apps/api/src/app.ts`, `apps/api/src/realtime/realtime-hub.ts` (CREATE/UPDATE)
- Build billing, payment, & report UI → `apps/web/src/features/admin/billing/AdminBillingPanel.tsx`, `apps/web/src/app/admin/billing/page.tsx`, `apps/web/src/features/ordering/TableOrdersPanel.tsx` (CREATE/UPDATE)
- Add billing/payment tests → `apps/api/src/modules/billing/billing.test.ts` (CREATE)

## Tests added
- `apps/api/src/modules/billing/billing.test.ts`: 2 test suites covering accepted-order aggregation (cancelled excluded), partial/mixed payment rejection (`400`), pending online attempt blocking concurrent attempts and cash verification (`409`), retry after `failed` reconciliation, webhook HMAC signature & exact `billId`/`amountPaise` matching + deduplication, admin cash verification, `table_sessions` closure (`closed`) + `tables.status = 'Needs cleaning'`, daily sales report totals with `"external refunds not included"`, and HTTP role enforcement.

## Validation results
- `npm run db:migrate --workspace=@restaurant/api`: PASS (`0009_billing_and_payments.sql` applied)
- `npm run build` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run typecheck` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run test`:
  - `@restaurant/shared`: 2/2 PASS
  - `@restaurant/api`: 35/35 non-skipped PASS (1 skipped: `live Supabase RLS check` when `SUPABASE_DB_URL` is unset in test run)
  - `@restaurant/web`: 3/3 PASS

## Deviations from the plan
- None.

## Issues encountered
- `npm run test` ran with `BypassSandbox: true` because HTTP/WebSocket tests bind ephemeral `127.0.0.1` ports blocked by the Windows sandbox.
