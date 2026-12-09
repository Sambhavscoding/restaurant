# Implementation Report — RO-03 Owner-Provisioned Staff Login & Server-Side Permissions

**Plan**: `.claude/plans/ro-03-staff-auth-permissions.md`   **Branch**: none (git not yet initialized)   **Status**: COMPLETE

## Summary

Implemented owner-provisioned staff authentication, Resend-delivered 6-digit email OTPs, backend-managed 12-hour opaque sessions (SHA-256 hashed in Supabase), host-only `HttpOnly` cookies with `Origin` CSRF protection, server-side role and table-assignment middleware, a one-time `bootstrap-admin` CLI, and minimal `/staff/login` and `/admin/setup` frontend routes.

## Tasks completed

- Shared contracts & config → `packages/shared/src/index.ts`, `apps/api/package.json`, `apps/api/src/config/env.ts` (UPDATE)
- Migration → `supabase/migrations/0003_staff_auth_otp.sql` (CREATE, applied to Supabase)
- Auth core & CLI → `apps/api/src/auth/otp-crypto.ts`, `apps/api/src/auth/email-sender.ts`, `apps/api/src/auth/staff-auth.service.ts`, `apps/api/src/auth/staff-auth.routes.ts`, `apps/api/src/auth/staff.routes.ts`, `apps/api/src/auth/bootstrap-admin.ts` (CREATE)
- Middleware & wiring → `apps/api/src/middleware/csrf.ts`, `apps/api/src/middleware/staff-auth.middleware.ts` (CREATE); `apps/api/src/app.ts`, `apps/api/src/server.ts` (UPDATE)
- Frontend auth/setup shell → `apps/web/src/features/staff-auth/StaffLoginForm.tsx`, `apps/web/src/features/staff-auth/AdminStaffPanel.tsx`, `apps/web/src/app/staff/login/page.tsx`, `apps/web/src/app/admin/setup/page.tsx` (CREATE)
- Tests → `apps/api/src/auth/staff-auth.test.ts` (CREATE)

## Tests added

- `apps/api/src/auth/staff-auth.test.ts`: 3 tests covering 6-digit OTP generation + HMAC verification + SHA-256 session hashing, `StaffAuthService` (active-only login, 5 wrong-attempt invalidation, deactivation session/socket revocation hook), and HTTP cookie/CSRF/role checks.

## Validation results

- `npm run build` — PASS (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web` Next.js build including `/staff/login` and `/admin/setup`)
- `npm run typecheck` — PASS (all 3 workspaces)
- `npm run test` — PASS (14 passed: 2 in `@restaurant/shared`, 12 in `@restaurant/api`; 1 live-DB RLS test skipped when `SUPABASE_DB_URL` is not in test env)
- `npm run db:migrate --workspace=@restaurant/api` — PASS (`0003_staff_auth_otp.sql` applied to Supabase)

## Deviations from the plan

- Skipped updating `apps/api/.env.example` because it had been renamed/replaced by `apps/api/.env`.

## Issues encountered

- None.
