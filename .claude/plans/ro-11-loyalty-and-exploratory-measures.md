# Feature: RO-11 — Add loyalty enrollment, card access, stamps, and exploratory measures

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-11), `restaurant-ordering-architecture-updated` (§§4, 7), `supabase/migrations/0002_core_domain_tables.sql` (`loyalty_card_offers`, `loyalty_cards`, `stamp_ledger_entries`, `reward_redemptions`, `ratings`), `apps/api/src/modules/guest-sessions/guest-crypto.ts`, and `apps/api/src/modules/payments/payments.service.ts`.

All requirements are settled upstream by RO-11, Architecture §§4 & 7, and the existing `0002` schema; no open clarifying questions block implementation.

## Feature Description

Implement universal loyalty enrollment, accountless phone + email OTP card access/redemption, append-only daily stamp issuance on qualifying paid bills, post-bill ratings, and observational-only pilot reporting:
- **Universal Offer & Accountless Email OTP (`apps/api/src/modules/loyalty/`):**
  - On a paid bill (or standalone `/loyalty` page), eligible first-time primary diners (no existing `loyalty_cards` row) are offered the loyalty card and can accept or decline (`loyalty_card_offers`). A diner who declines may still enroll on a later visit.
  - Enrollment (`purpose = "enroll"`) or card viewing/redemption (`purpose = "access"`) sends a 6-digit email OTP (`EmailSender` + HMAC-SHA256 in `loyalty_otp_challenges`, 10-minute expiry, max 5 wrong attempts).
  - Creating a `loyalty_cards` row happens **only** after verifying the email OTP and linking the verified email to the normalized `primary_diners` phone hash.
  - Verifying an access OTP issues a short-lived `ro_loyalty_session` HttpOnly cookie so the customer can view their card (`GET /api/loyalty/card`) and redeem rewards (`POST /api/loyalty/redeem`) without any customer login/registration.
- **Daily Stamp Ledger & Idempotent Redemptions:**
  - `PaymentsService` triggers `onBillPaid` -> `LoyaltyService.issueStampForPaidBill(restaurantId, billId)`: if the table session's `primary_diner_id` has an active `loyalty_cards` row, inserts `+1` into `stamp_ledger_entries` (enforcing `UNIQUE (restaurant_id, primary_diner_id, earned_date)` so at most 1 stamp per primary phone per day) and increments `loyalty_cards.stamp_count` atomically.
  - `POST /api/loyalty/redeem`: Accepts `rewardTier` (`"5_stamp"` | `"10_stamp"`), `billId`, and `idempotencyKey`; atomically deducts 5 or 10 stamps and inserts into `reward_redemptions` with `UNIQUE (restaurant_id, loyalty_card_id, idempotency_key)`. Reward details, minimum bill, and expiry display `"To be configured post-pitch"` without inventing business values.
- **Post-Payment Ratings & Observational Pilot Report:**
  - `POST /api/loyalty/ratings`: Records 1–5 star score + optional private feedback (`ratings` table, 1 per `bill_id`).
  - `GET /api/admin/reports/pilot` (`admin` only): Reports offer acceptance, enrolled-diner 60-day returns, stamps issued, redemptions, order completion count, and ratings summary as **observations only** (no causal comparison, no card/no-card assignment, no lift test).
- **Frontend UI (`/loyalty` & `/admin/billing`):**
  - `/loyalty` (`LoyaltyCardPanel.tsx`): Accountless phone + email OTP enrollment/access, stamp count & ledger history, and `5_stamp` / `10_stamp` redemption with post-pitch configuration notice.
  - `/admin/billing`: Adds Pilot Observational Measures card alongside the daily collection report.

## User Story

As a repeat diner or restaurant owner
I want an accountless phone + email OTP loyalty card with automatic daily stamps on paid bills and observational pilot metrics
So that diners earn and redeem stamps safely without passwords, and the owner can observe acceptance and repeat visits without flawed causal claims.

## Problem Statement

`loyalty_card_offers`, `loyalty_cards`, `stamp_ledger_entries`, `reward_redemptions`, and `ratings` exist in `0002_core_domain_tables.sql`, but there is no `loyalty` module, no email OTP challenge table for diners, no `onBillPaid` stamp issuance, no idempotent redemption, and no observational pilot report.

## Solution Statement

Add `0010_loyalty_otp_and_idempotency.sql` (`loyalty_otp_challenges`, `loyalty_access_sessions`, `idempotency_key` on `reward_redemptions`, and `app.lookup_restaurant_by_slug`), implement `LoyaltyService` and `createLoyaltyRouter`, hook `issueStampForPaidBill` into `PaymentsService`, add `GET /api/admin/reports/pilot`, and build `/loyalty` + pilot report UI.

## Out of Scope / Non-Goals

- Not included: Card/no-card randomized assignment, fixed-group behavior, 10-point lift test, guardrails, intention-to-treat, or mixed-group causal analysis (deferred to optional future controlled pilot epic).
- Not included: Inventing reward descriptions, minimum bill thresholds, card expiry dates, or deletion schedules (marked as open post-pitch configuration).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0010_loyalty_otp_and_idempotency.sql`, `packages/shared/src/index.ts`, `apps/api/src/modules/loyalty/**`, `apps/api/src/modules/payments/payments.service.ts`, `apps/api/src/app.ts`, `apps/web/src/app/loyalty/page.tsx`, `apps/web/src/features/loyalty/LoyaltyCardPanel.tsx`, `apps/web/src/features/admin/billing/AdminBillingPanel.tsx`
**Dependencies**: `EmailSender`, `otp-crypto`, `guest-crypto`, `PaymentsService`

## Related Work

**Implements**: RO-11 (`restaurant-qr-ordering.md` lines 161–175)
**Back-references**:
- `.claude/plans/ro-03-staff-auth-permissions.md` - Why: reuses `EmailSender` and `otp-crypto` HMAC patterns
- `.claude/plans/ro-10-billing-payments-reports.md` - Why: hooks `onBillPaid` to issue qualifying daily stamps

---

## CONTEXT REFERENCES

### Relevant Codebase Files IMPORTANT: YOU MUST READ THESE FILES BEFORE IMPLEMENTING!

- `supabase/migrations/0002_core_domain_tables.sql` (lines 256–335) - Why: `loyalty_card_offers`, `loyalty_cards`, `stamp_ledger_entries`, `reward_redemptions`, `ratings` schemas
- `apps/api/src/auth/otp-crypto.ts` - Why: `generateSixDigitOtp`, `hmacOtp`, `verifyOtpHmac`, `generateSessionToken`, `hashToken`
- `apps/api/src/modules/guest-sessions/guest-crypto.ts` - Why: `normalizePhoneNumber` and `hashPhoneForRestaurant`
- `apps/api/src/modules/payments/payments.service.ts` - Why: `PaymentEventListener.onBillPaid` hook
- `apps/api/src/app.ts` - Why: `AppDependencies`, `otpSecret`, `phoneSecret`, `emailSender`

### New Files to Create

- `supabase/migrations/0010_loyalty_otp_and_idempotency.sql`
- `apps/api/src/modules/loyalty/loyalty.service.ts`
- `apps/api/src/modules/loyalty/loyalty.routes.ts`
- `apps/api/src/modules/loyalty/loyalty.test.ts`
- `apps/web/src/app/loyalty/page.tsx`
- `apps/web/src/features/loyalty/LoyaltyCardPanel.tsx`

---

## STEP-BY-STEP TASKS

### CREATE supabase/migrations/0010_loyalty_otp_and_idempotency.sql

- **IMPLEMENT**:
  - `loyalty_otp_challenges` with `FORCE ROW LEVEL SECURITY` + `tenant_isolation`.
  - `loyalty_access_sessions` (`token_hash UNIQUE`, `restaurant_id`, `primary_diner_id`, `loyalty_card_id`, `expires_at`) with `FORCE ROW LEVEL SECURITY` + `tenant_isolation`.
  - `ALTER TABLE reward_redemptions ADD COLUMN IF NOT EXISTS idempotency_key text;` + `UNIQUE INDEX uq_reward_redemptions_idempotency ON reward_redemptions (restaurant_id, loyalty_card_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
  - Hardened `SECURITY DEFINER` `app.lookup_restaurant_by_slug(p_slug text)` and `app.lookup_loyalty_session_by_token_hash(p_token_hash text)` (`SET search_path = pg_catalog, public, app`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO app_api_user`).
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`
- **SATISFIES**: AC #2, #3, #4

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS` for `LOYALTY_OFFER_RESPONSE: "/api/loyalty/offer-response"`, `LOYALTY_OTP_REQUEST: "/api/loyalty/otp/request"`, `LOYALTY_OTP_VERIFY: "/api/loyalty/otp/verify"`, `LOYALTY_CARD: "/api/loyalty/card"`, `LOYALTY_REDEEM: "/api/loyalty/redeem"`, `LOYALTY_RATINGS: "/api/loyalty/ratings"`, `ADMIN_REPORTS_PILOT: "/api/admin/reports/pilot"`.
  - Add `LoyaltyCardDto`, `StampLedgerEntryDto`, `RewardTier = "5_stamp" | "10_stamp"`, `RewardRedemptionDto`, `PilotReportDto`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/shared }`
- **SATISFIES**: AC #1–#6

### CREATE apps/api/src/modules/loyalty/loyalty.service.ts & loyalty.routes.ts & UPDATE app.ts

- **IMPLEMENT**:
  - `LoyaltyService`:
    - `recordOfferOutcome(restaurantId, primaryDinerId, billId, outcome: "accepted" | "declined")`
    - `requestOtp({ restaurantSlug, phone, email, purpose, billId? })`: Normalizes phone, hashes with `phoneSecret`, resolves `primary_diners` (or creates/finds for `enroll` on a later visit), verifies email matches `loyalty_cards.verified_email` when `purpose === "access"`, generates 6-digit OTP via `otp-crypto`, stores HMAC in `loyalty_otp_challenges`, sends via `EmailSender`.
    - `verifyOtp({ restaurantSlug, phone, code, purpose })`: Enforces 5 wrong attempts & 10m expiry; if `purpose === "enroll"`, creates `loyalty_cards` (`stamp_count = 2` default or existing) with `verified_email`; issues `ro_loyalty_session` token stored hashed in `loyalty_access_sessions`.
    - `getCard(restaurantId, loyaltyCardId)` & `redeemReward(restaurantId, loyaltyCardId, billId, rewardTier, idempotencyKey)`: Atomic `stamp_count` deduction (`>= 5` or `>= 10`) + `reward_redemptions` insert with idempotency key.
    - `issueStampForPaidBill(restaurantId, billId)`: Wired to `PaymentsService` `onBillPaid` (and `RealtimeHub.getAppHooks()`), issues at most 1 stamp per `primary_diner_id` per UTC date (`ON CONFLICT (restaurant_id, primary_diner_id, earned_date) DO NOTHING`).
    - `submitRating(restaurantId, billId, score, privateFeedback?)`.
    - `getPilotReport(restaurantId)`: Returns observational-only counts (offer acceptance, enrolled-diner 60-day returns, stamps issued, redemptions, completed orders, ratings average/count) with explicit non-causal notice.
  - Mount `createLoyaltyRouter` in `app.ts` and hook `issueStampForPaidBill` into `PaymentsService` `onBillPaid`.
- **VALIDATE**: `npm run build --workspace=@restaurant/api; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/api }`
- **SATISFIES**: AC #1–#7

### CREATE apps/web/src/app/loyalty/page.tsx, LoyaltyCardPanel.tsx & UPDATE AdminBillingPanel.tsx

- **IMPLEMENT**:
  - `/loyalty` (`LoyaltyCardPanel.tsx`): Restaurant slug + phone + email OTP enrollment/access flow, card stamp count & ledger, `5_stamp` / `10_stamp` redemption with `"To be configured post-pitch"` notice, and post-bill rating form.
  - `AdminBillingPanel.tsx`: Add Pilot Observational Measures card fetching `GET /api/admin/reports/pilot`.
- **VALIDATE**: `npm run build --workspace=@restaurant/web; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/web }`
- **SATISFIES**: AC #1, #2, #3, #5, #6

### CREATE apps/api/src/modules/loyalty/loyalty.test.ts

- **IMPLEMENT**:
  - Test offer accept/decline and later-visit enrollment after decline.
  - Test email OTP enrollment (card created only after OTP verify) and 5-wrong-attempt lockout.
  - Test daily stamp limit (max 1 per primary phone per day across multiple paid bills) and idempotent reward redemption.
  - Test observational pilot report (verifies no causal comparison fields and explicit non-causal notice).
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
- **SATISFIES**: All ACs #1–#7

---

## ACCEPTANCE CRITERIA

- [ ] Eligible first-time primary diners are offered the card and can accept or decline.
- [ ] Declining diners can enroll on a later visit; `loyalty_cards` is created only after verified email is linked to phone.
- [ ] Customer enters phone and verifies email OTP to view card or redeem; no customer password/registration.
- [ ] Stamps issue only after qualifying paid bills, at most 1 per primary phone per day; idempotency prevents duplicate stamps/redemptions.
- [ ] Reward details, minimum bill, and expiry remain marked `"To be configured post-pitch"`.
- [ ] Pilot report shows observational measures only with no causal comparison or randomized group assignment.
