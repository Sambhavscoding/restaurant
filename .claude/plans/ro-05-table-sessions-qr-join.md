# Feature: RO-05 — Implement table sessions, QR join, codes, and table operations

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-05), `restaurant-ordering-architecture-updated` (§2, §7, §9), `restaurant-repeat-visits.prd.md`, the RO-01–RO-04 codebase, and Stitch screens `G1 — QR Table Join (/join)` and `W1 — Tables & Service Calls (/waiter)`.

## Feature Description

Implement waiter-managed table sessions, QR/4-digit-code guest joining, restricted guest sessions, multi-layer join rate-limiting/lockouts, emergency code replacement, transactional table moves, and cleaning state transitions:
- **Table Sessions & Operations (`/waiter`, `/api/tables/**`):** Waiters (assigned to the table, with `admin` override) can seat guests at an `Empty` active table to open a `table_session` with a CSPRNG 4-digit `join_code` (unique among active sessions in the restaurant), replace the code in an emergency (with actor, timestamp, reason, and optional `disconnectAllGuests`), disconnect guests, move a party to an `Empty` active destination table in a single deadlock-safe transaction (moving session, code, primary diner, cart/orders/lockout, marking source `Needs cleaning`, and notifying the destination waiter), mark `Needs cleaning` tables as `Empty`, and change a session's `primary_diner` (with audit log).
- **Deactivation Guard:** Update `SetupService.deactivateTable` (from RO-04) to block deactivating a table with an `active` session.
- **QR & 4-Digit Code Join (`/join`, `/api/guest/join-info`, `/api/guest/join`):**
  - First guest on a session must provide a phone number (validated/normalized to E.164 e.g. `+91XXXXXXXXXX`, hashed with `HMAC-SHA256` using dedicated `PHONE_HMAC_SECRET` + `restaurant_id`, storing only `phone_hash` and `phone_last4` in `primary_diners` — never logging the raw phone). Concurrent first-guests serialize via `FOR UPDATE` on `table_sessions` so only the first committed request becomes `is_primary = true`.
  - Subsequent guests may skip phone entry.
  - Guests receive a random `ro_guest_session` `HttpOnly` host-only cookie (only SHA-256 hash stored in `cart_members.guest_token_hash`), scoped strictly to `table_session_id` (so it remains valid across table moves and expires when the session closes or the guest is disconnected).
- **Multi-Layer Lockout & Alerting:**
  - Server issues a random `HttpOnly` `ro_device_id` cookie (rate-limited per IP, looser limit for shared restaurant Wi-Fi).
  - Wrong code attempts are recorded in `table_join_attempts` (hashes only, never storing the entered code): 5 wrong attempts per device+table -> 15-minute device block; 15 wrong attempts per table in 15 minutes -> locks new joins (`join_locked_at = now()`), clears prior alert acknowledgement, emits `TableSessionEventListener` hook (for RO-08), and writes `audit_events`.
  - Correct code does not count as a wrong attempt and clears the device's recent wrong-attempt count for that session.

## User Story

As a waiter and dine-in guest
I want waiters to open/manage table sessions with a 4-digit code and guests to join their table via QR + code
So that only physically present diners can access the table's ordering session, with safe emergency code replacement and table moves.

## Problem Statement

After RO-04, tables and QR tokens exist in the database, but there is no table-session lifecycle, no guest join endpoint or restricted guest auth middleware, no brute-force lockout/alerting on 4-digit codes, and no transactional table-move or cleaning-state workflow.

## Solution Statement

1. **Migration (`supabase/migrations/0005_table_sessions.sql`):**
   - Add `primary_diner_id`, `join_locked_at`, `join_alert_acknowledged_at`, `join_alert_acknowledged_by` to `table_sessions`.
   - Add partial unique indexes `uq_table_sessions_active_table` and `uq_table_sessions_active_code`.
   - Create `table_join_attempts` (with `FORCE ROW LEVEL SECURITY` + `app_api_user` grants).
   - Add `SECURITY DEFINER` lookup functions `app.lookup_table_by_qr_token` and `app.lookup_guest_session_by_token_hash`.
2. **Config & Crypto (`apps/api/src/config/env.ts`, `guest-crypto.ts`):**
   - Add `PHONE_HMAC_SECRET` (kept strictly separate from `OTP_HMAC_SECRET`).
   - Implement phone normalization (`+91` / E.164), restaurant-salted HMAC-SHA256 phone hashing, CSPRNG 4-digit code generation, and guest/device token hashing.
3. **Services & Middleware (`apps/api/src/modules/tables/`, `apps/api/src/modules/guest-sessions/`, `apps/api/src/middleware/guest-auth.middleware.ts`):**
   - `table-sessions.service.ts` + `tables.routes.ts` (staff table operations + `TableSessionEventListener` hook for RO-08).
   - `guest-join.service.ts` + `guest-join.routes.ts` (QR join info, atomic primary diner linking, multi-layer lockouts, `ro_guest_session` & `ro_device_id` cookies).
   - Update `setup.service.ts` to block deactivating a table with an open session.
4. **Frontend (`apps/web/src/app/join/`, `apps/web/src/app/waiter/`):**
   - `/join` (`G1`): QR landing, unverified-phone notice, 4-digit code entry, lockout feedback.
   - `/waiter` (`W1`): Live table grid (polling every 5s), lockout alert banner with acknowledgement, open session, replace code, disconnect guests, move table, and mark clean.

## Out of Scope / Non-Goals

- Not included: Menu browsing / shared cart / order submission (deferred to **RO-06**, which will consume `requireGuestAuth` from RO-05).
- Not included: Live WebSocket push delivery (deferred to **RO-08**; RO-05 provides `TableSessionEventListener` hooks and `/waiter` polling).
- Not included: Bill payment & automatic session close on confirmed full payment (deferred to **RO-10**; RO-05 provides session close/cleaning transitions).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0005_table_sessions.sql`, `packages/shared/src/index.ts`, `apps/api/src/config/env.ts`, `apps/api/src/modules/tables/**`, `apps/api/src/modules/guest-sessions/**`, `apps/api/src/middleware/guest-auth.middleware.ts`, `apps/api/src/modules/setup/setup.service.ts`, `apps/web/src/app/join/**`, `apps/web/src/app/waiter/**`
**Dependencies**: None (uses existing `pg`, `express`, `node:crypto`, `next`, `react`)

## Related Work

**Implements**: `RO-05` in [restaurant-qr-ordering.md](../../restaurant-qr-ordering.md)
**Back-references**:
- [ro-03-staff-auth-permissions.md](.claude/plans/ro-03-staff-auth-permissions.md) - Why: `requireStaffAuth`, `requireRole`, `requireTableAssignment`, `csrf.ts`, and `SECURITY DEFINER` lookup pattern.
- [ro-04-restaurant-setup-menu-admin.md](.claude/plans/ro-04-restaurant-setup-menu-admin.md) - Why: `tables.qr_token`, `tables.is_active`, `SetupService.deactivateTable`.

**Forward-references**:
- `RO-06` will use `requireGuestAuth` (`req.guestSession`) for shared cart & ordering.
- `RO-08` will subscribe to `TableSessionEventListener` for real-time lockout alerts, table moves, and guest disconnects.

---

## CONTEXT REFERENCES

### Relevant Codebase Files IMPORTANT: YOU MUST READ THESE FILES BEFORE IMPLEMENTING!

- `supabase/migrations/0002_core_domain_tables.sql` (lines 31-62, 99-133) - Why: `tables`, `table_sessions`, `primary_diners`, `cart_members` schema.
- `supabase/migrations/0003_staff_auth_otp.sql` - Why: `SECURITY DEFINER` function pattern for `app_api_user` pre-tenant lookups.
- `apps/api/src/middleware/staff-auth.middleware.ts` (lines 1-165) - Why: `parseCookies`, `requireStaffAuth`, `requireRole`, `requireTableAssignment`.
- `apps/api/src/modules/setup/setup.service.ts` (lines 285-320) - Why: `deactivateTable` where open-session check must be added.
- `apps/api/src/config/env.ts` (lines 1-79) - Why: `ApiConfig` and `loadApiConfig`.
- `apps/api/src/app.ts` (lines 1-100) - Why: Router mounting and secret validation.

### New Files to Create

- `supabase/migrations/0005_table_sessions.sql`
- `apps/api/src/modules/guest-sessions/guest-crypto.ts`
- `apps/api/src/modules/tables/table-sessions.service.ts`
- `apps/api/src/modules/tables/tables.routes.ts`
- `apps/api/src/modules/guest-sessions/guest-join.service.ts`
- `apps/api/src/modules/guest-sessions/guest-join.routes.ts`
- `apps/api/src/middleware/guest-auth.middleware.ts`
- `apps/api/src/modules/tables/table-sessions.test.ts`
- `apps/api/src/modules/guest-sessions/guest-join.test.ts`
- `apps/web/src/features/guest-join/GuestJoinCard.tsx`
- `apps/web/src/app/join/page.tsx`
- `apps/web/src/features/waiter/WaiterTablesPanel.tsx`
- `apps/web/src/app/waiter/page.tsx`

---

## IMPLEMENTATION PLAN

### Phase 1: Migration, Config & Shared Contracts

**Tasks:**
- Create `supabase/migrations/0005_table_sessions.sql`.
- Add `phoneHmacSecret` (`PHONE_HMAC_SECRET`) to `apps/api/src/config/env.ts`.
- Extend `packages/shared/src/index.ts` with `API_PATHS` and DTOs/requests for table sessions, waiter operations, and guest join.

### Phase 2: Backend Table Sessions, Guest Join & Middleware

**Depends on:** Phase 1

**Tasks:**
- Create `guest-crypto.ts` (phone normalization, restaurant-salted HMAC-SHA256, CSPRNG 4-digit code, token hashing).
- Create `table-sessions.service.ts` & `tables.routes.ts` (open session, replace code, disconnect guests, move table with ordered `FOR UPDATE` locks, mark clean, acknowledge alert, update primary diner, plus `TableSessionEventListener` hooks).
- Update `setup.service.ts` to block deactivating a table with an open session.
- Create `guest-join.service.ts`, `guest-join.routes.ts`, and `guest-auth.middleware.ts`.
- Wire routers in `apps/api/src/app.ts`.

### Phase 3: Frontend `/join` and `/waiter` UIs

**Depends on:** Phase 1

**Tasks:**
- Build `GuestJoinCard.tsx` & `apps/web/src/app/join/page.tsx` (`G1 — QR Table Join`).
- Build `WaiterTablesPanel.tsx` & `apps/web/src/app/waiter/page.tsx` (`W1 — Tables & Service Calls`).

### Phase 4: Tests & Full-Stack Validation

**Depends on:** Phase 2, Phase 3

**Tasks:**
- Add unit & HTTP integration tests in `table-sessions.test.ts` and `guest-join.test.ts`.
- Apply migration `0005_table_sessions.sql` to Supabase.
- Run `npm run build`, `npm run typecheck`, `npm run test`, and live RLS test.

---

## STEP-BY-STEP TASKS

IMPORTANT: Execute every task in order, top to bottom. Each task is atomic and independently testable.

### CREATE supabase/migrations/0005_table_sessions.sql

- **IMPLEMENT**:
  - `ALTER TABLE table_sessions ADD COLUMN IF NOT EXISTS primary_diner_id uuid, ADD COLUMN IF NOT EXISTS join_locked_at timestamptz, ADD COLUMN IF NOT EXISTS join_alert_acknowledged_at timestamptz, ADD COLUMN IF NOT EXISTS join_alert_acknowledged_by uuid;`
  - Add FKs `(restaurant_id, primary_diner_id) REFERENCES primary_diners(restaurant_id, id) ON DELETE SET NULL` and `(restaurant_id, join_alert_acknowledged_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL`.
  - Add partial unique indexes:
    - `CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_table ON table_sessions (restaurant_id, table_id) WHERE status = 'active';`
    - `CREATE UNIQUE INDEX IF NOT EXISTS uq_table_sessions_active_code ON table_sessions (restaurant_id, join_code) WHERE status = 'active' AND join_code IS NOT NULL;`
  - Create `table_join_attempts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT, table_session_id uuid NOT NULL, device_hash text NOT NULL, ip_hash text NOT NULL, attempted_at timestamptz NOT NULL DEFAULT now())` with FK to `table_sessions(restaurant_id, id) ON DELETE CASCADE`, index on `(restaurant_id, table_session_id, attempted_at)`, `FORCE ROW LEVEL SECURITY`, `tenant_isolation` policy, and `GRANT SELECT, INSERT, UPDATE, DELETE ON table_join_attempts TO app_api_user`.
  - Create `SECURITY DEFINER` functions `app.lookup_table_by_qr_token(p_qr_token text)` and `app.lookup_guest_session_by_token_hash(p_token_hash text)` with `GRANT EXECUTE ... TO app_api_user`.
- **PATTERN**: `supabase/migrations/0003_staff_auth_otp.sql`
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2, #3, #4, #5, #6

### UPDATE apps/api/src/config/env.ts & packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `phoneHmacSecret?: string` (`PHONE_HMAC_SECRET`) to `ApiConfig` and `loadApiConfig`.
  - Add `API_PATHS` entries: `WAITER_TABLES: "/api/tables"`, `GUEST_JOIN_INFO: "/api/guest/join-info"`, `GUEST_JOIN: "/api/guest/join"`, `GUEST_ME: "/api/guest/me"`.
  - Add DTOs & request types: `TableSessionDto`, `WaiterTableSummaryDto`, `GuestJoinInfoResponse`, `GuestJoinRequest`, `GuestSessionDto`, `ReplaceJoinCodeRequest`, `MoveTableRequest`, `ChangePrimaryDinerRequest`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared && npm run typecheck --workspace=@restaurant/shared`
- **SATISFIES**: AC #1–#7

### CREATE apps/api/src/modules/guest-sessions/guest-crypto.ts

- **IMPLEMENT**:
  - `normalizePhoneNumber(raw: string): { e164: string; last4: string }`: strips whitespace/punctuation, normalizes 10-digit Indian mobile or `0...`/`91...`/`+91...` to `+91XXXXXXXXXX` (or valid E.164 `+\d{10,15}`), throws validation error otherwise.
  - `hashPhoneForRestaurant(e164: string, restaurantId: string, secret: string): string`: `HMAC-SHA256(secret, "${restaurantId}:${e164}")`.
  - `generateFourDigitCode(): string`: `randomInt(0, 10000).toString().padStart(4, "0")`.
  - `generateGuestToken()` / `generateDeviceId()` / `hashToken()`.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2

### CREATE apps/api/src/modules/tables/table-sessions.service.ts & tables.routes.ts & UPDATE setup.service.ts

- **IMPLEMENT**:
  - `TableSessionEventListener` interface (`onTableJoinLocked`, `onTableMoved`, `onGuestsDisconnected`, `onCodeReplaced`) for RO-08.
  - `TableSessionsService`:
    - `listTablesWithSessions(restaurantId, actorStaffId, role)`: returns active tables (filtered by `assignedWaiterId` for `waiter` or all for `admin`) with current active `TableSessionDto` (including `joinCode`, `joinLockedAt`, `joinAlertAcknowledgedAt`, `joinAlertAcknowledgedByName`, `guestCount`).
    - `openTableSession(restaurantId, actorStaffId, tableId)`: locks table `FOR UPDATE`, checks `is_active && status === 'Empty'`, retries CSPRNG 4-digit code up to 20 times on `23505` collision, sets `tables.status = 'Occupied'`, audits `table_session.opened`.
    - `replaceJoinCode(restaurantId, actorStaffId, tableId, { reason, disconnectAllGuests })`: requires non-empty `reason`, locks session `FOR UPDATE`, generates new unique 4-digit code, resets lockout/alert fields, optionally disconnects all active `cart_members` and invokes `onGuestsDisconnected`, invokes `onCodeReplaced`, audits `table_session.code_replaced`.
    - `disconnectGuests(restaurantId, actorStaffId, tableId, reason?)`: disconnects active `cart_members`, invokes `onGuestsDisconnected`, audits `table_session.guests_disconnected`.
    - `moveTable(restaurantId, actorStaffId, sourceTableId, destinationTableId)`: locks both `tables` rows in sorted UUID order `FOR UPDATE`, verifies source has active session and destination is `is_active && status === 'Empty'`, moves `table_sessions.table_id` (preserving code, primary diner, cart/orders, lockout), sets source `Needs cleaning` and destination `Occupied`, notifies destination waiter if `assigned_waiter_id` differs, invokes `onTableMoved`, audits `table.moved`.
    - `markTableClean(restaurantId, actorStaffId, tableId)`: locks table `FOR UPDATE`, verifies `status === 'Needs cleaning'`, sets `status = 'Empty'`, audits `table.marked_clean`.
    - `acknowledgeJoinAlert(restaurantId, actorStaffId, tableId)`: sets `join_alert_acknowledged_at = now()`, `join_alert_acknowledged_by = actorStaffId`, audits `table_session.alert_acknowledged`.
    - `changePrimaryDiner(restaurantId, actorStaffId, tableId, phone)`: normalizes & hashes phone, upserts `primary_diners`, updates `table_sessions.primary_diner_id`, audits `table_session.primary_diner_changed`.
  - `tables.routes.ts`: protected by `requireStaffAuth(pool)`, `requireRole("waiter", "admin")`, and `requireTableAssignment(pool, { allowAdminOverride: true })` on source `:tableId` routes.
  - Update `SetupService.deactivateTable` in `apps/api/src/modules/setup/setup.service.ts` to reject with 409 `TABLE_HAS_OPEN_SESSION` if an `active` `table_sessions` row exists for `tableId`.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #4, #5, #6, #7

### CREATE apps/api/src/modules/guest-sessions/guest-join.service.ts, guest-join.routes.ts & guest-auth.middleware.ts & UPDATE app.ts

- **IMPLEMENT**:
  - `GuestJoinService`:
    - `getJoinInfo(qrToken)`: resolves `app.lookup_table_by_qr_token`, returns `GuestJoinInfoResponse` (`requiresPhone`, `isLocked`, `tableNumber`, `restaurantName`, `notice`).
    - `joinTable(qrToken, { code, phone?, deviceId, ip })`:
      - Enforces IP rate limit (looser, e.g. 40 attempts/15m per IP+table) and device+table lockout (5 wrong attempts in 15m -> 429) and table-wide lockout (`join_locked_at` or 15 wrong attempts in 15m -> locks new joins, resets `join_alert_acknowledged_at`, triggers `onTableJoinLocked`, audits `table_session.join_locked` without storing entered code).
      - On valid code: clears device wrong attempts for that session; locks `table_sessions` `FOR UPDATE`; if `primary_diner_id IS NULL`, requires & hashes phone (atomic first-writer-wins); creates `cart_members` row with SHA-256 of random `guestToken`; returns `GuestSessionDto` + `guestToken`.
    - `guest-join.routes.ts`: sets `HttpOnly`, `SameSite=Lax`, `Secure` (on HTTPS) `ro_device_id` (rate-limited per IP, e.g. 60/15m) and `ro_guest_session` cookies; `GET /api/guest/me` returns current `GuestSessionDto`.
    - `guest-auth.middleware.ts`: `requireGuestAuth(pool)` validates `ro_guest_session` cookie via `app.lookup_guest_session_by_token_hash`, rejects closed sessions or disconnected members, sets `req.guestSession`.
    - Mount `createTablesRouter` and `createGuestJoinRouter` in `apps/api/src/app.ts` (using `PHONE_HMAC_SECRET`, with test fallback when `APP_ENV=test`).
- **VALIDATE**: `npm run build --workspace=@restaurant/api && npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2, #3, #4, #5, #6

### CREATE Frontend `/join` and `/waiter` UIs

- **IMPLEMENT**:
  - `apps/web/src/features/guest-join/GuestJoinCard.tsx` & `apps/web/src/app/join/page.tsx`: QR join flow (`G1`), unverified-phone notice, 4-digit code input, error/lockout display.
  - `apps/web/src/features/waiter/WaiterTablesPanel.tsx` & `apps/web/src/app/waiter/page.tsx`: Table cards (`W1`), 5s polling for lockout alerts + acknowledge button (showing acknowledger), open session (shows 4-digit code), replace code modal/form, disconnect guests, move table selector, and mark clean button.
- **VALIDATE**: `npm run build --workspace=@restaurant/web && npm run typecheck --workspace=@restaurant/web`
- **SATISFIES**: AC #1, #3, #5, #6, #7

### CREATE apps/api/src/modules/tables/table-sessions.test.ts & apps/api/src/modules/guest-sessions/guest-join.test.ts

- **IMPLEMENT**:
  - `table-sessions.test.ts`: Test simultaneous session opening on same table (one wins), code collision retry & duplicate rejection, emergency code replacement (with/without disconnecting guests, audit reason), deadlock-safe table move (preserving code/lockout/session, rejecting non-empty destination, marking source `Needs cleaning`, waiter notification), mark clean -> `Empty`, and `SetupService.deactivateTable` blocked when session is open.
  - `guest-join.test.ts`: Test phone normalization & restaurant-salted HMAC-SHA256 (different hashes across restaurants, separate from `OTP_HMAC_SECRET`), atomic concurrent first-guest primary diner race (first wins, second joins non-primary), 5-attempt device lockout, 15-attempt table lockout + staff alert + re-alert after replacement, device count reset on valid join, guest cookie surviving table move, and `requireGuestAuth` rejecting staff routes / disconnected guests.
- **VALIDATE**: `npm run build && npm run typecheck && npm run test`
- **SATISFIES**: AC #1–#7

---

## VALIDATION COMMANDS

```bash
npm run db:migrate --workspace=@restaurant/api
npm run build
npm run typecheck
npm run test
node --env-file=apps/api/.env --test apps/api/dist/policies/rls-check.test.js
```

---

## ACCEPTANCE CRITERIA

- [ ] Waiter can open a table session on an `Empty` active table, generating a unique 4-digit code.
- [ ] Guests can join via QR + 4-digit code; first guest links normalized/salted-HMAC `primary_diner` atomically; guest receives restricted `HttpOnly` `ro_guest_session` cookie.
- [ ] Enforce 5 wrong attempts per device/table (15-min block), 15 per table/15 min (stops new joins, sets `join_locked_at`, alerts `/waiter`), and looser per-IP rate limits; entered codes are never stored/audited.
- [ ] Emergency code replacement requires a reason, invalidates old code immediately, preserves or disconnects guests as requested, and audits actor/time/reason.
- [ ] Table move runs in one transaction with ordered row locks, rejects non-empty destinations, preserves session/code/lockout (guest cookie stays valid), marks old table `Needs cleaning`, and notifies destination waiter.
- [ ] `Needs cleaning` transitions to `Empty` only on waiter confirmation; `SetupService.deactivateTable` blocks deactivating a table with an open session.
- [ ] All builds, typechecks, unit/HTTP tests, and live RLS tests pass.

---

## OPEN QUESTIONS / ASSUMPTIONS

- Assumed — `RO-05` uses `/waiter` 5-second polling for lockout alerts and `TableSessionEventListener` hooks so `RO-08` can plug in WebSocket pushes without changing service logic.

## AMENDMENTS

- `2026-12-07` — **Single-Controller Table Change (Delta Plan for Approval):**
  - **Migration (`0006_single_controller_and_carts.sql`):** Add `controller_token_hash text`, `controller_claimed_at timestamptz`, `controller_revoked_at timestamptz` to `table_sessions` (removing reliance on `cart_members`). Update `app.lookup_table_by_qr_token` to return `has_controller` and `app.lookup_guest_session_by_token_hash` to authenticate directly against `table_sessions.controller_token_hash` where `status = 'active' AND controller_revoked_at IS NULL`.
  - **Guest Join (`guest-join.service.ts`, `GuestJoinCard.tsx`):** First guest with valid 4-digit code + phone atomically sets `controller_token_hash` and `primary_diner_id` (`FOR UPDATE` on `table_sessions`). Any second device entering the code when `controller_token_hash IS NOT NULL AND controller_revoked_at IS NULL` receives `409 TABLE_ALREADY_CONTROLLED`: *"This table is already being ordered by another guest. Please ask them or call a waiter."* with no menu/cart access.
  - **Waiter/Admin Control (`table-sessions.service.ts`, `tables.routes.ts`, `WaiterTablesPanel.tsx`):** Replace `disconnectGuests` with `revokeController` (clears/revokes `controller_token_hash`) and add `transferController` (`POST /api/tables/:tableId/transfer-control` — revokes current controller, optionally updates `primary_diner_id`, allows next guest with code to claim control, and writes `audit_events`). Table moves keep the same `controller_token_hash` and `primary_diner_id`.
  - **Tests:** Add/update tests in `table-sessions.test.ts` and `guest-join.test.ts` for: two phones joining at once, second device blocked, controller handover (old cookie rejected), table move keeping control, and replacement code collision retry against another active code.
