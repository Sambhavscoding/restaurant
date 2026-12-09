# Feature: RO-15 — Verify the integrated pitch prototype on phones

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-15), `restaurant-ordering-architecture-updated` (§§2, 5, 8, 10–11), `apps/web/src/app/page.tsx`, and all modules RO-01 through RO-14.

All requirements are settled upstream by RO-15 and Architecture §§2, 5, 8, 10–11; no open clarifying questions block implementation.

## Feature Description

Finalize deployment configuration, deterministic dummy-data seeding, home-page prototype navigation, phone-demo runbook, and an end-to-end integrated verification test suite covering all critical guest/staff/kitchen/admin/loyalty/AI/recovery flows:
- **Deployment Configs (`render.yaml`, `apps/web/vercel.json`):**
  - `render.yaml` for `@restaurant/api` (`PROTOTYPE_DATA_MODE=dummy`, `PAYMENT_MODE=test_only`, `APP_ENV=prototype`, `/health` check).
  - `apps/web/vercel.json` with `/api/:path*` same-origin rewrite template so HttpOnly cookies work on real phones over Vercel/Render default domains.
- **Idempotent Dummy Seed Script (`apps/api/src/db/seed-prototype.ts`):**
  - Seeds `bistro-demo` restaurant, `Main Dining` outlet, `admin`/`waiter`/`kitchen` staff, `T1`–`T6` tables (`qr-t1`..`qr-t6`), and multilingual dummy menu items with verified allergen tags.
- **Prototype Surface Links & Phone Demo Runbook (`apps/web/src/app/page.tsx`, `docs/runbooks/phone-demo-runbook.md`):**
  - Add direct links on `/` to all prototype routes while keeping the `PITCH PROTOTYPE · Data Mode: DUMMY · Payments: TEST_ONLY` banner and `Open Prototype Gates` visible.
  - Document phone-by-phone demo verification steps (Vercel rewrite cookies, direct WS ticket + reconnect, QR join, kitchen timer survival, test payment, loyalty OTP, AI tap-menu fallback, Recovery mode rehearsal, and open gates).
- **End-to-End Integrated Flow Test (`apps/api/src/e2e/prototype-flow.test.ts`):**
  - Exercises the full integrated HTTP + WebSocket workflow across `createApp` and `RealtimeHub` to verify zero integration regressions.

## User Story

As a founder/presenter
I want deployment configs, a deterministic dummy seed script, a phone demo runbook, and an end-to-end verification test
So that I can demonstrate the entire prototype reliably on real phones with zero live charges or unverified claims.

## Problem Statement

Individual modules RO-01–RO-14 are implemented and unit-tested, but there is no `render.yaml` / `vercel.json` deployment manifest, no `db:seed` dummy data script, no clickable links to all routes on `/`, no phone demo runbook, and no single end-to-end test chaining all modules together.

## Solution Statement

Add `render.yaml`, `apps/web/vercel.json`, `apps/api/src/db/seed-prototype.ts` (`db:seed` script), `docs/runbooks/phone-demo-runbook.md`, clickable surface links on `apps/web/src/app/page.tsx`, and `apps/api/src/e2e/prototype-flow.test.ts`.

## Out of Scope / Non-Goals

- Not included: Live production hosting provisioning, custom domains, or live payment/AI credentials.

## Feature Metadata

**Feature Type**: Integration & Verification
**Estimated Complexity**: Medium
**Primary Systems Affected**: `render.yaml`, `apps/web/vercel.json`, `apps/api/src/db/seed-prototype.ts`, `apps/api/package.json`, `apps/web/src/app/page.tsx`, `docs/runbooks/phone-demo-runbook.md`, `apps/api/src/e2e/prototype-flow.test.ts`
**Dependencies**: RO-01 through RO-14

## Related Work

**Implements**: RO-15 (`restaurant-qr-ordering.md` lines 220–235)

---

## STEP-BY-STEP TASKS

### CREATE render.yaml & apps/web/vercel.json

- **IMPLEMENT**:
  - `render.yaml` defining the `restaurant-api` web service (`buildCommand`, `startCommand`, `healthCheckPath: /health`, `PROTOTYPE_DATA_MODE: dummy`, `PAYMENT_MODE: test_only`, `APP_ENV: prototype`).
  - `apps/web/vercel.json` with `/api/:path*` rewrite rule for Render backend URL.
- **VALIDATE**: `npm run typecheck`

### CREATE apps/api/src/db/seed-prototype.ts & UPDATE apps/api/package.json

- **IMPLEMENT**:
  - Idempotent seed script creating `bistro-demo`, `Main Dining` outlet, 3 staff accounts, 6 tables (`T1`–`T6`), and 4 multilingual menu items with dummy allergen tags.
  - Add `"db:seed": "tsx src/db/seed-prototype.ts"` to `apps/api/package.json`.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`

### UPDATE apps/web/src/app/page.tsx & CREATE docs/runbooks/phone-demo-runbook.md

- **IMPLEMENT**:
  - Add clickable links to all prototype surfaces on `apps/web/src/app/page.tsx` while keeping the prototype banner and `Open Prototype Gates`.
  - Write `docs/runbooks/phone-demo-runbook.md` covering all 8 RO-15 acceptance criteria.
- **VALIDATE**: `npm run build --workspace=@restaurant/web; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/web }`

### CREATE apps/api/src/e2e/prototype-flow.test.ts

- **IMPLEMENT**:
  - End-to-end test exercising `/api/health`, `/api/prototype/status`, `/api/ws-tickets` + WS auth, `/api/ai/chat`, `/api/admin/reports/daily`, `/api/admin/reports/pilot`, and `/api/privacy/notice` over a single `createApp` + `RealtimeHub` server.
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
