# Feature: RO-03 — Implement owner-provisioned staff login and server-side permissions

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-03), `restaurant-ordering-architecture-updated` (§§5, 7, 9), and the RO-01/RO-02 codebase.

## Feature Description

Implement owner-provisioned staff authentication and server-side authorization:
- One-time first-admin bootstrap CLI (`apps/api/src/auth/bootstrap-admin.ts`) creating the initial restaurant, outlet, and active `admin` membership.
- Admin-only staff provisioning & deactivation endpoints (`POST /api/staff`, `GET /api/staff`, `POST /api/staff/:staffId/deactivate`).
- Resend-delivered 6-digit email OTP login (`POST /api/auth/staff/request-otp`, `POST /api/auth/staff/verify-otp`, `POST /api/auth/staff/logout`, `GET /api/auth/staff/me`) with HMAC-SHA256 code storage, 10-minute expiry, 5-attempt invalidation, 60s resend cooldown, 3/15m & 5/day per-email limits, and IP/device rate limits.
- Backend-managed opaque session tokens (only SHA-256 hash stored in `staff_sessions`), 12-hour expiry, host-only `HttpOnly` + `SameSite=Lax` + `Secure` (HTTPS) cookie through the Vercel `/api/*` rewrite, and CSRF protection (`Origin` validation + custom header/JSON check).
- Authorization middleware (`requireStaffAuth`, `requireRole`, `requireTableAssignment`) enforcing role, restaurant, and waiter table assignment on the server, plus session/socket revocation hooks on deactivation.
- Minimal functional frontend screens in `apps/web/src/features/staff-auth/` (`/staff/login` and `/admin/setup`) ready to be styled/replaced with Google Stitch designs.

## User Story

As a restaurant owner/admin
I want to provision named staff accounts with specific roles and have staff sign in via single-use email OTPs
So that every waiter, kitchen, and admin action is individually attributable, server-authorized, and immediately revocable.

## Problem Statement

Without RO-03, there is no way to authenticate staff, enforce role/table permissions on API routes, or attribute privileged actions to named staff members.

## Solution Statement

1. **Migration (`0003_staff_auth_otp.sql`):** Add `staff_otp_challenges` with `FORCE ROW LEVEL SECURITY`, plus narrow `SECURITY DEFINER` lookup functions (`app.lookup_active_staff_for_login`, `app.lookup_staff_session_by_token_hash`) so `app_api_user` can resolve a login email or session cookie hash to `(restaurant_id, staff_id, role)` before entering `withTenantTransaction`.
2. **Auth & Crypto (`apps/api/src/auth/`):**
   - `otp-crypto.ts`: HMAC-SHA256 for 6-digit OTPs (`OTP_HMAC_SECRET`), SHA-256 for session tokens, timing-safe comparison.
   - `email-sender.ts`: Resend API adapter (`RESEND_API_KEY`) with safe local dev fallback when `APP_ENV=development|test` and key is unset.
   - `staff-auth.service.ts`: OTP request/verify, rate-limit enforcement, session creation/revocation, and admin-only staff CRUD/deactivation.
   - `staff-auth.routes.ts` & `staff.routes.ts`: Express routers mounted in `app.ts`.
   - `bootstrap-admin.ts`: One-time setup script (`npm run auth:bootstrap-admin --workspace=@restaurant/api`).
3. **Middleware (`apps/api/src/middleware/`):**
   - `csrf.ts`: Enforces `Origin` matching `config.frontendOrigin` on state-changing cookie requests.
   - `staff-auth.middleware.ts`: `requireStaffAuth`, `requireRole(...roles)`, `requireTableAssignment` (checks `tables.assigned_waiter_id` inside `withTenantTransaction`).
4. **Frontend (`apps/web`):**
   - `/staff/login` and `/admin/setup` wired to `/api/auth/staff/*` and `/api/staff/*` (ready for Google Stitch UI drop-in).

## Out of Scope / Non-Goals

- Not included: Guest 4-digit table-code login (RO-05).
- Not included: WebSocket ticket issuance/disconnection implementation (RO-08; RO-03 provides a `SessionRevocationListener` hook that RO-08 subscribes to).
- Not included: Public staff signup or Clerk.

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0003_staff_auth_otp.sql`, `apps/api/src/auth/**`, `apps/api/src/middleware/**`, `packages/shared/src/index.ts`, `apps/web/src/app/staff/login/**`, `apps/web/src/app/admin/setup/**`
**Dependencies**: `cookie-parser` (or lightweight built-in cookie header parser — zero extra deps needed!)

## Related Work

**Implements**: `RO-03` in [restaurant-qr-ordering.md](../../restaurant-qr-ordering.md)
**Back-references**: [ro-01-prototype-skeleton.md](.claude/plans/ro-01-prototype-skeleton.md), [ro-02-tenant-supabase-foundation.md](.claude/plans/ro-02-tenant-supabase-foundation.md)

---

## IMPLEMENTATION PLAN

### Phase 1: Shared Contracts & Migration
- Add staff auth & staff management types to `packages/shared/src/index.ts`.
- Create `supabase/migrations/0003_staff_auth_otp.sql` (`staff_otp_challenges`, `SECURITY DEFINER` login/session lookup functions, `app_api_user` grants).

### Phase 2: Auth Core, Crypto & Email Adapter (`apps/api/src/auth/`)
- `otp-crypto.ts`: 6-digit CSPRNG OTP, HMAC-SHA256 verification with `timingSafeEqual`, random 32-byte session token + SHA-256 hash.
- `email-sender.ts`: Resend REST API sender + dev/test sink.
- `staff-auth.service.ts`: OTP limits (60s resend, 3/15m, 5/day, 5 wrong attempts, IP/device cap), single-use consumption, 12h session, deactivation revocation.
- `bootstrap-admin.ts`: One-time CLI to seed restaurant, outlet, and first admin.

### Phase 3: Middleware & Routes (`apps/api/src/middleware/`, `apps/api/src/auth/`)
- `csrf.ts`: Origin check for state-changing requests.
- `staff-auth.middleware.ts`: `requireStaffAuth`, `requireRole`, `requireTableAssignment`.
- `staff-auth.routes.ts` & `staff.routes.ts`, mounted in `apps/api/src/app.ts`.

### Phase 4: Minimal Frontend Auth & Provisioning Shell (`apps/web`)
- `apps/web/src/features/staff-auth/` + `/staff/login` + `/admin/setup` routes (functional, ready for Stitch UI replacement).

### Phase 5: Tests & Verification
- `apps/api/src/auth/staff-auth.test.ts`: Unit tests for OTP crypto, rate limits, 5-attempt invalidation, new OTP invalidating old, 12h expiry, deactivation revocation, CSRF Origin rejection, and role/table-assignment enforcement.

---

## VALIDATION COMMANDS

```bash
npm run build
npm run typecheck
npm run test
npm run db:migrate --workspace=@restaurant/api
```

---

## ACCEPTANCE CRITERIA

- [ ] Only admin can add/deactivate staff; first admin created via `bootstrap-admin` script.
- [ ] Login succeeds only for active pre-provisioned staff accounts.
- [ ] OTP is 6 digits, single-use, 10-min expiry, 5-attempt invalidation, 60s/3-per-15m/5-per-day/IP/device limits; new OTP invalidates old.
- [ ] Session token is random, stored hashed (`SHA-256`), 12h expiry, revoked on logout or deactivation.
- [ ] Cookie is `HttpOnly`, `SameSite=Lax`, host-only (no `Domain` attribute), `Secure` on HTTPS, with CSRF `Origin` protection.
- [ ] Every staff API action checks role, restaurant, and table assignment on the server.

---

## THIRD-PARTY & ENV SETUP NEEDED FOR RO-03

- **Resend:** Create a free Resend account, verify a sending domain (or use Resend's test address), and set `RESEND_API_KEY` + `RESEND_FROM_EMAIL` in `apps/api/.env` and Render. *(Locally without `RESEND_API_KEY`, OTPs print to the API server console in `development` mode only.)*
- **OTP Secret:** Generate a 32+ byte random secret for `OTP_HMAC_SECRET` in `apps/api/.env` and Render.
