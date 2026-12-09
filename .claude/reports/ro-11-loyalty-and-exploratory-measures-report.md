# Implementation Report — RO-11: Loyalty Enrollment, Card Access, Stamps & Exploratory Measures

**Plan**: `.claude/plans/ro-11-loyalty-and-exploratory-measures.md`   **Branch**: `N/A (not a git repository)`   **Status**: COMPLETE

## Summary
Implemented universal loyalty offer tracking, accountless phone + email OTP enrollment and card access (`LoyaltyService` & `createLoyaltyRouter`), daily-capped stamp issuance (`issueStampForPaidBill` hooked into `PaymentsService.onBillPaid`), idempotent `5_stamp`/`10_stamp` reward redemptions, post-payment ratings, observational-only pilot reporting (`GET /api/admin/reports/pilot`), `/loyalty` page, and the pilot observational measures card on `/admin/billing`.

## Tasks completed
- Create loyalty OTP migration → `supabase/migrations/0010_loyalty_otp_and_idempotency.sql` (CREATE, applied via `db:migrate`)
- Update shared contracts → `packages/shared/src/index.ts` (UPDATE)
- Create loyalty module & wire `app.ts` → `apps/api/src/modules/loyalty/loyalty.service.ts`, `apps/api/src/modules/loyalty/loyalty.routes.ts`, `apps/api/src/app.ts` (CREATE/UPDATE)
- Create `/loyalty` & pilot report UI → `apps/web/src/features/loyalty/LoyaltyCardPanel.tsx`, `apps/web/src/app/loyalty/page.tsx`, `apps/web/src/features/admin/billing/AdminBillingPanel.tsx` (CREATE/UPDATE)
- Add loyalty tests → `apps/api/src/modules/loyalty/loyalty.test.ts` (CREATE)

## Tests added
- `apps/api/src/modules/loyalty/loyalty.test.ts`: Covers offer decline + later-visit email OTP enrollment (card created only after OTP verify), wrong-OTP rejection, daily stamp cap (max 1 per primary phone per day across 2 paid bills), idempotent 5-stamp redemption, post-pitch config notice, and observational-only pilot report.

## Validation results
- `npm run db:migrate --workspace=@restaurant/api`: PASS (`0010_loyalty_otp_and_idempotency.sql` applied)
- `npm run build` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run typecheck` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run test`:
  - `@restaurant/shared`: 2/2 PASS
  - `@restaurant/api`: 36/36 non-skipped PASS (1 skipped: `live Supabase RLS check` when `SUPABASE_DB_URL` is unset in test run)
  - `@restaurant/web`: 3/3 PASS

## Deviations from the plan
- None.

## Issues encountered
- `npm run test` ran with `BypassSandbox: true` because HTTP/WebSocket tests bind ephemeral `127.0.0.1` ports blocked by the Windows sandbox; `next build` hit transient Windows `EPERM` mkdir errors before succeeding cleanly.
