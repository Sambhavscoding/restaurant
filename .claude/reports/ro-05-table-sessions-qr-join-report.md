# Implementation Report — RO-05 Table Sessions, QR Join, Codes, and Table Operations

**Plan**: `.claude/plans/ro-05-table-sessions-qr-join.md`   **Branch**: none (git not yet initialized)   **Status**: COMPLETE

## Summary

Implemented waiter-managed table sessions, QR + 4-digit code guest joining, restricted `ro_guest_session` and `ro_device_id` cookies, multi-layer join lockouts (5-attempt device/table, 15-attempt table-wide with staff alerting, and looser per-IP limits), emergency code replacement, deadlock-safe transactional table moves, cleaning state transitions, and the open-session deactivation guard on `SetupService.deactivateTable`.

## Tasks completed

- Migration → `supabase/migrations/0005_table_sessions.sql` (CREATE, applied to Supabase)
- Config & shared contracts → `apps/api/src/config/env.ts`, `packages/shared/src/index.ts` (UPDATE)
- Guest crypto & join → `apps/api/src/modules/guest-sessions/guest-crypto.ts`, `apps/api/src/modules/guest-sessions/guest-join.service.ts`, `apps/api/src/modules/guest-sessions/guest-join.routes.ts`, `apps/api/src/middleware/guest-auth.middleware.ts` (CREATE)
- Table sessions & deactivation guard → `apps/api/src/modules/tables/table-sessions.service.ts`, `apps/api/src/modules/tables/tables.routes.ts` (CREATE); `apps/api/src/modules/setup/setup.service.ts`, `apps/api/src/app.ts` (UPDATE)
- Frontend UIs → `apps/web/src/features/guest-join/GuestJoinCard.tsx`, `apps/web/src/app/join/page.tsx`, `apps/web/src/features/waiter/WaiterTablesPanel.tsx`, `apps/web/src/app/waiter/page.tsx` (CREATE)
- Tests → `apps/api/src/modules/tables/table-sessions.test.ts`, `apps/api/src/modules/guest-sessions/guest-join.test.ts` (CREATE)

## Tests added

- `apps/api/src/modules/tables/table-sessions.test.ts`: 1 comprehensive test covering single-session opening, concurrent open rejection, `SetupService.deactivateTable` blocked while session is active, emergency code replacement (reason required, guest disconnect hook), deadlock-safe table move (preserving code, rejecting non-empty destination, marking source `Needs cleaning`, notifying destination waiter), and `markTableClean`.
- `apps/api/src/modules/guest-sessions/guest-join.test.ts`: 3 tests covering phone normalization & restaurant-salted HMAC-SHA256, 5-attempt device lockout, 15-attempt table lockout + staff alert, device attempt reset on valid join, atomic primary diner linking, and HTTP `ro_guest_session` cookie surviving a table move while being denied on staff endpoints and after guest disconnect.

## Validation results

- `npm run db:migrate --workspace=@restaurant/api` — PASS (`0005_table_sessions.sql` applied to Supabase)
- `npm run build` — PASS (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web` Next.js build including `/join` and `/waiter`)
- `npm run typecheck` — PASS (all 3 workspaces)
- `npm run test` — PASS (2 passed in `@restaurant/shared`; 22 passed in `@restaurant/api`, 1 live-DB RLS test skipped when `SUPABASE_DB_URL` is unset in default test env)
- `node --env-file=apps/api/.env --test apps/api/dist/policies/rls-check.test.js` — PASS (7/7 passed, 0 skipped)

## Deviations from the plan

- None.

## Issues encountered

- Initial run of `guest-join.test.ts` hit a mock SQL substring match where `DELETE FROM table_join_attempts` matched `sql.includes("FROM table_join_attempts")`; fixed the mock branch order and re-verified all tests pass.
