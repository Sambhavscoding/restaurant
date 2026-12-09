# Implementation Report — RO-14: Razorpay Sandbox Gateway Adapter (Approval-Gated)

**Plan**: `.claude/plans/ro-14-razorpay-sandbox-adapter.md`   **Branch**: `N/A (not a git repository)`   **Status**: COMPLETE

## Summary
Implemented the approval-gated `RazorpaySandboxAdapter` behind `PaymentGatewayAdapter`, added sandbox-guarded Razorpay environment configuration in `env.ts` (explicitly rejecting `rzp_live_*` keys in `test_only` mode), added `X-Razorpay-Signature` raw-body HMAC-SHA256 verification support in `payments.routes.ts`, and wired conditional selection in `app.ts` (falling back to `TestPaymentSimulatorAdapter` when sandbox keys are unset).

## Tasks completed
- Add sandbox Razorpay config → `apps/api/src/config/env.ts` (UPDATE)
- Create Razorpay sandbox adapter & wire routes/app → `apps/api/src/modules/payments/providers/razorpay/razorpay.adapter.ts`, `apps/api/src/modules/payments/payments.routes.ts`, `apps/api/src/app.ts` (CREATE/UPDATE)
- Add Razorpay tests → `apps/api/src/modules/payments/providers/razorpay/razorpay.test.ts` (CREATE)

## Tests added
- `apps/api/src/modules/payments/providers/razorpay/razorpay.test.ts`: 2 test suites covering live-key rejection (`rzp_live_*`), Checkout/dynamic UPI QR attempt creation, status reconciliation, and raw-body `X-Razorpay-Signature` HMAC-SHA256 verification.

## Validation results
- `npm run build` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run typecheck` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run test`:
  - `@restaurant/shared`: 2/2 PASS
  - `@restaurant/api`: 43/43 non-skipped PASS (1 skipped: `live Supabase RLS check` when `SUPABASE_DB_URL` is unset in test run)
  - `@restaurant/web`: 3/3 PASS

## Deviations from the plan
- None.

## Issues encountered
- `npm run test` ran with `BypassSandbox: true` because HTTP/WebSocket tests bind ephemeral `127.0.0.1` ports blocked by the Windows sandbox.
