# Implementation Report — RO-04 Restaurant Setup & Menu Administration

**Plan**: `.claude/plans/ro-04-restaurant-setup-menu-admin.md`   **Branch**: none (git not yet initialized)   **Status**: COMPLETE

## Summary

Implemented single-outlet restaurant setup, table/QR/waiter administration, multilingual (`en`/`hi`/`bn`) menu & Hinglish search administration, kitchen-only allergen verification, and transaction-safe item availability guards across Supabase, `@restaurant/shared`, `@restaurant/api`, and `@restaurant/web`.

## Tasks completed

- Migration → `supabase/migrations/0004_menu_and_setup.sql` (CREATE, applied to Supabase)
- Shared contracts → `packages/shared/src/index.ts` (UPDATE)
- Setup module → `apps/api/src/modules/setup/setup.service.ts`, `apps/api/src/modules/setup/setup.routes.ts` (CREATE)
- Menu & search module → `apps/api/src/modules/menu/menu-search.ts`, `apps/api/src/modules/menu/menu.service.ts`, `apps/api/src/modules/menu/menu.routes.ts` (CREATE)
- API wiring → `apps/api/src/app.ts` (UPDATE)
- Stitch palette & UIs → `apps/web/src/app/globals.css`, `apps/web/src/app/admin/setup/page.tsx` (UPDATE); `apps/web/src/features/admin/setup/AdminTablesPanel.tsx`, `apps/web/src/features/admin/menu/AdminMenuPanel.tsx`, `apps/web/src/app/admin/menu/page.tsx`, `apps/web/src/features/kitchen/KitchenAllergensPanel.tsx`, `apps/web/src/app/kitchen/allergens/page.tsx` (CREATE)
- Tests → `apps/api/src/modules/setup/setup.test.ts`, `apps/api/src/modules/menu/menu.test.ts` (CREATE)

## Tests added

- `apps/api/src/modules/setup/setup.test.ts`: 2 tests covering 0 active tables, deactivating the last table, reactivating a table, `outlets.table_count = max(activeTableCount, 1)` without violating `CHECK (table_count > 0)`, QR token regeneration, and waiter role/active/tenant validation.
- `apps/api/src/modules/menu/menu.test.ts`: 4 tests covering Hinglish diacritic/punctuation normalization & alias limits & `exact > prefix > contains` ranking, unverified allergen exclusion, automatic `allergen_verified = false` reset on edit, kitchen-only allergen verification (`403` for admin), `GET /api/menu` omitting sold-out items, and `assertItemsAvailable(client, restaurantId, itemIds)` (`SELECT ... FOR SHARE`, failed order rollback, duplicate/empty/inactive/foreign IDs, typed `ItemsUnavailableError`).

## Validation results

- `npm run build` — PASS (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web` Next.js build including `/admin/setup`, `/admin/menu`, `/kitchen/allergens`, `/staff/login`)
- `npm run typecheck` — PASS (all 3 workspaces)
- `npm run test` — PASS (2 passed in `@restaurant/shared`; 18 passed in `@restaurant/api`, 1 live-DB RLS test skipped when `SUPABASE_DB_URL` is unset in test env)
- `npm run db:migrate --workspace=@restaurant/api` — PASS (`0004_menu_and_setup.sql` applied to Supabase)

## Deviations from the plan

- Added `POST /api/admin/tables/:tableId/reactivate` in `setup.routes.ts` and `SetupService.reactivateTable` to support table reactivation in both tests and `/admin/setup` UI while keeping `outlets.table_count` in sync.

## Issues encountered

- Initial `next build` in the Windows sandbox hit a transient `EPERM` on `mkdir` for `.next/types/app/staff`; re-running `npm run build` succeeded cleanly.
