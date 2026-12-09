# Feature: RO-04 — Build restaurant setup and menu administration

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-04), `restaurant-ordering-architecture-updated` (§§4, 8, 9), the RO-01/RO-02/RO-03 codebase, and the Stitch `DineQR Ordering Web App` screens (`A1 — Staff & Table Setup`, `A2 — Menu & Allergens Management`).

## Feature Description

Build single-outlet restaurant setup, table/QR/waiter administration, and multilingual menu & allergen administration:
- **Outlet & Table Setup (`/admin/setup`):** Admin can rename the single outlet, view derived active table count (display-only, never an editable source of truth), create tables with random unguessable `qr_token` values, assign active `waiter` staff from the same restaurant, regenerate QR tokens with an explicit invalidation warning, and deactivate tables (soft-deactivation preserving history; RO-05 will later block deactivation during open sessions).
- **Menu & Multilingual Administration (`/admin/menu`):** Admin can create/edit menu categories and items with English, Hindi, and Bengali names/descriptions, prices (`price_paise`), prep times (`prep_minutes`), dietary tags (`veg`, `non_veg`, `jain`), Hinglish `search_aliases`, and availability (`is_available` / sold out).
- **Kitchen-Only Allergen Verification (`/kitchen/allergens`):** Admin may add/edit `allergen_tags` on a dish, which always saves as `allergen_verified = false`. Any edit to a dish's tags, name, or description resets `allergen_verified = false`. Only `kitchen` staff can set `allergen_verified = true` (recording `allergen_verified_by` and `allergen_verified_at`). Both `kitchen` and `admin` can toggle `is_available`.
- **Sold-Out & Allergen Safety Seams:** Guest-facing `GET /api/menu` omits sold-out and inactive items, and allergen filters exclude dishes with unverified tags. `MenuService.assertItemsAvailable` validates restaurant ownership, `is_active`, and `is_available` (returning failed IDs) for RO-06 cart/order transactions. Deterministic Hinglish/multilingual search (`GET /api/menu/search`) matches exact -> prefix -> contains on normalized names and `search_aliases` within available items for the restaurant.

## User Story

As a restaurant admin and kitchen staff member
I want to configure our outlet's tables, waiter assignments, multilingual menu items, Hinglish aliases, availability, and kitchen-verified allergen tags
So that guests only see accurate, available dishes and safety-verified allergen information without inventing catalog data.

## Problem Statement

After RO-03, staff can log in and manage staff accounts, but there is no backend or UI to configure the outlet/tables/waiter assignments, manage multilingual menu categories/items, enforce kitchen-only allergen verification, or guard carts/search against sold-out or unverified items.

## Solution Statement

1. **Migration (`supabase/migrations/0004_menu_and_setup.sql`):**
   - Add `is_active` and `deactivated_at` to `tables` so tables are deactivated instead of deleted.
   - Add `is_active`, `allergen_verified_by`, `allergen_verified_at`, and `search_aliases` (with GIN index) to `menu_items`, plus supporting tenant-scoped indexes.
2. **Shared Contracts (`packages/shared/src/index.ts`):**
   - Add `API_PATHS` and DTOs/request types for outlet, tables, menu categories, menu items, kitchen allergen verification, public menu, and deterministic menu search.
3. **Setup Module (`apps/api/src/modules/setup/`):**
   - `setup.service.ts` & `setup.routes.ts` for admin-only outlet, table CRUD, QR token regeneration (`crypto.randomBytes(24).toString("base64url")`), waiter assignment validation (active + `waiter` role + same `restaurant_id`), and `audit_events` logging.
4. **Menu Module (`apps/api/src/modules/menu/`):**
   - `menu-search.ts`: normalization (NFKD diacritic strip, lowercase, trim, strip punctuation) and deterministic `exact -> prefix -> contains` ranking over available items + `search_aliases` validation (max 15 aliases, max 40 chars each).
   - `menu.service.ts` & `menu.routes.ts`: admin category/item CRUD, automatic `allergen_verified = false` reset on name/description/tag edits, kitchen-only allergen verification endpoint, admin+kitchen sold-out toggle, guest-facing `GET /api/menu` and `GET /api/menu/search`, and `assertItemsAvailable` seam for RO-06.
5. **Frontend (`apps/web/src/`):**
   - Apply Stitch `DineQR Ordering Web App` palette tokens (`#00442E` primary, `#FCF9F4` background, `#994700` secondary, `#1B7A3D` veg, `#B42318` non-veg) in `globals.css`.
   - Upgrade `/admin/setup` (`A1 — Staff & Table Setup`) with Outlet & Table/QR/Waiter management alongside existing `AdminStaffPanel`.
   - Create `/admin/menu` (`A2 — Menu & Allergens Management`) for categories, multilingual items, Hinglish `search_aliases`, sold-out toggles, and unverified allergen tagging.
   - Create `/kitchen/allergens` (focused kitchen-only view) for kitchen staff to verify allergen tags and toggle sold-out status.

## Out of Scope / Non-Goals

- Not included: Table session creation, 4-digit join codes, QR guest login, table moves, or `Needs cleaning` transitions (deferred to **RO-05**).
- Not included: Blocking table deactivation when a table session is open (table sessions do not exist yet; **RO-05** will add that check to `deactivateTable`).
- Not included: Shared cart endpoints or order submission (deferred to **RO-06**, which will call `MenuService.assertItemsAvailable`).
- Not included: LLM/AI chat integration or fuzzy matching (deferred to AI ordering ticket; RO-04 provides deterministic `exact -> prefix -> contains` search only).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: Medium-High
**Primary Systems Affected**: `supabase/migrations/0004_menu_and_setup.sql`, `packages/shared/src/index.ts`, `apps/api/src/modules/setup/**`, `apps/api/src/modules/menu/**`, `apps/api/src/app.ts`, `apps/web/src/app/admin/setup/**`, `apps/web/src/app/admin/menu/**`, `apps/web/src/app/kitchen/allergens/**`
**Dependencies**: None (uses existing `pg`, `express`, `node:crypto`, `next`, `react`)

## Related Work

**Implements**: `RO-04` in [restaurant-qr-ordering.md](../../restaurant-qr-ordering.md)
**Back-references**:
- [ro-02-tenant-supabase-foundation.md](.claude/plans/ro-02-tenant-supabase-foundation.md) - Why: `restaurants`, `outlets`, `tables`, `menu_categories`, `menu_items`, `audit_events` tables and `withTenantTransaction` RLS pattern.
- [ro-03-staff-auth-permissions.md](.claude/plans/ro-03-staff-auth-permissions.md) - Why: `requireStaffAuth`, `requireRole`, `audit_events` insertion, and `/admin/setup` shell.

**Forward-references**:
- `RO-05` will add open-session guard to `SetupService.deactivateTable` and consume `tables.qr_token`.
- `RO-06` will call `MenuService.assertItemsAvailable` on cart add and order submit inside the same transaction.

---

## CONTEXT REFERENCES

### Relevant Codebase Files IMPORTANT: YOU MUST READ THESE FILES BEFORE IMPLEMENTING!

- `supabase/migrations/0001_tenant_foundation.sql` (lines 48-68) - Why: `outlets` schema and RLS policy.
- `supabase/migrations/0002_core_domain_tables.sql` (lines 31-97, 336-421) - Why: Existing `tables`, `menu_categories`, `menu_items`, `audit_events` columns, FKs, and `app_api_user` grants.
- `apps/api/src/db/tenant-context.ts` (lines 1-38) - Why: `withTenantTransaction` and `QueryableClient` pattern.
- `apps/api/src/middleware/staff-auth.middleware.ts` (lines 62-118) - Why: `requireStaffAuth` and `requireRole` middleware.
- `apps/api/src/auth/staff.routes.ts` (lines 1-86) - Why: Express router structure, `ApiErrorResponse` handling, `req.staffSession!`.
- `apps/api/src/auth/staff-auth.service.ts` (lines 340-412) - Why: `audit_events` insert pattern inside `withTenantTransaction`.
- `apps/api/src/app.ts` (lines 27-90) - Why: Mounting new routers under `if (deps.pool)`.
- `packages/shared/src/index.ts` (lines 1-113) - Why: Shared `API_PATHS`, DTOs, and request/error types.
- `apps/web/src/app/globals.css` (lines 1-130) - Why: Base CSS variables and utility classes.
- `apps/web/src/features/staff-auth/AdminStaffPanel.tsx` (lines 1-143) - Why: Client fetch pattern (`credentials: "include"`, `X-Requested-With: fetch`).

### New Files to Create

- `supabase/migrations/0004_menu_and_setup.sql` - Schema additions for table deactivation, menu item soft-deactivation, kitchen allergen verification metadata, and `search_aliases` with GIN index.
- `apps/api/src/modules/setup/setup.service.ts` - Outlet, table CRUD, QR regeneration, waiter assignment, and audit logging.
- `apps/api/src/modules/setup/setup.routes.ts` - Admin setup Express router.
- `apps/api/src/modules/setup/setup.test.ts` - Unit tests for table deactivation, waiter validation, QR token uniqueness, and derived table count.
- `apps/api/src/modules/menu/menu-search.ts` - Normalization, alias validation, and deterministic `exact -> prefix -> contains` search + allergen safety filter.
- `apps/api/src/modules/menu/menu.service.ts` - Category/item CRUD, allergen verification reset/commit, sold-out toggle, `assertItemsAvailable`, and public menu/search.
- `apps/api/src/modules/menu/menu.routes.ts` - Admin, kitchen, and public menu Express routers.
- `apps/api/src/modules/menu/menu.test.ts` - Unit tests for allergen verification rules, reset-on-edit, `assertItemsAvailable`, sold-out omission on public menu, and deterministic Hinglish search.
- `apps/web/src/features/admin/setup/AdminTablesPanel.tsx` - Outlet settings, table CRUD, waiter assignment, QR preview/regeneration warning, and table deactivation UI.
- `apps/web/src/features/admin/menu/AdminMenuPanel.tsx` - Categories + multilingual menu items + Hinglish aliases + sold-out + unverified allergen editor.
- `apps/web/src/app/admin/menu/page.tsx` - Admin menu page route (`/admin/menu`).
- `apps/web/src/features/kitchen/KitchenAllergensPanel.tsx` - Kitchen-only allergen verification & sold-out toggle panel.
- `apps/web/src/app/kitchen/allergens/page.tsx` - Kitchen allergen verification route (`/kitchen/allergens`).

### Relevant Documentation YOU SHOULD READ THESE BEFORE IMPLEMENTING!

- `restaurant-qr-ordering.md` (lines 58-70) - RO-04 scope and acceptance criteria.
- `restaurant-ordering-architecture-updated` (§4, §8, §9) - Menu/data boundaries, allergen safety, audit events.
- Stitch `A1 — Staff & Table Setup` (`projects/14160027967992937109/screens/node_3517742764326091614`) and `A2 — Menu & Allergens Management` (`projects/14160027967992937109/screens/node_16902666786702845759`) - Design tokens and section layout.

### Patterns to Follow

**Tenant-Scoped DB Transactions:**
Always wrap DB operations in `withTenantTransaction(pool, restaurantId, async (client) => { ... })` from `apps/api/src/db/tenant-context.ts`. Never query domain tables without setting `app.current_restaurant_id`.

**Audit Events:**
Insert into `audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)` inside the same `withTenantTransaction` as the mutation.

**Frontend Authenticated Requests:**
Send `credentials: "include"` on all fetches and `"X-Requested-With": "fetch"` + `"Content-Type": "application/json"` on `POST`/`PATCH`/`DELETE` requests to satisfy `csrf.ts`.

---

## IMPLEMENTATION PLAN

### Phase 1: Database Migration & Shared Contracts

**Tasks:**
- Create `supabase/migrations/0004_menu_and_setup.sql` adding `tables.is_active`, `tables.deactivated_at`, `menu_items.is_active`, `menu_items.allergen_verified_by`, `menu_items.allergen_verified_at`, `menu_items.search_aliases` + GIN index.
- Update `packages/shared/src/index.ts` with `API_PATHS` and DTOs/request contracts for setup, menu, kitchen allergens, and search.

### Phase 2: Backend Setup & Menu Services + Routes

**Depends on:** Phase 1

**Tasks:**
- Implement `apps/api/src/modules/setup/setup.service.ts` and `setup.routes.ts`.
- Implement `apps/api/src/modules/menu/menu-search.ts`, `menu.service.ts`, and `menu.routes.ts`.
- Mount both routers in `apps/api/src/app.ts`.

### Phase 3: Frontend Admin & Kitchen UIs

**Depends on:** Phase 1

**Tasks:**
- Add Stitch `DineQR` palette tokens to `apps/web/src/app/globals.css`.
- Build `AdminTablesPanel.tsx` and integrate into `apps/web/src/app/admin/setup/page.tsx` alongside `AdminStaffPanel`.
- Build `AdminMenuPanel.tsx` and `apps/web/src/app/admin/menu/page.tsx`.
- Build `KitchenAllergensPanel.tsx` and `apps/web/src/app/kitchen/allergens/page.tsx`.

### Phase 4: Testing & Full-Stack Validation

**Depends on:** Phase 2, Phase 3

**Tasks:**
- Add unit tests in `apps/api/src/modules/setup/setup.test.ts` and `apps/api/src/modules/menu/menu.test.ts`.
- Apply migration `0004_menu_and_setup.sql` to Supabase (if `SUPABASE_DIRECT_URL` is configured).
- Run `npm run build`, `npm run typecheck`, and `npm run test`.

---

## STEP-BY-STEP TASKS

IMPORTANT: Execute every task in order, top to bottom. Each task is atomic and independently testable.

### CREATE supabase/migrations/0004_menu_and_setup.sql

- **IMPLEMENT**:
  - `ALTER TABLE tables ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true, ADD COLUMN IF NOT EXISTS deactivated_at timestamptz;`
  - `ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true, ADD COLUMN IF NOT EXISTS allergen_verified_by uuid, ADD COLUMN IF NOT EXISTS allergen_verified_at timestamptz, ADD COLUMN IF NOT EXISTS search_aliases text[] NOT NULL DEFAULT '{}';`
  - Add composite FK `(restaurant_id, allergen_verified_by) REFERENCES staff_memberships(restaurant_id, id) ON DELETE SET NULL` (guarded with `DO $$ ... IF NOT EXISTS`).
  - Add `CREATE INDEX IF NOT EXISTS idx_menu_items_search_aliases ON menu_items USING GIN (search_aliases);`
  - Add `CREATE INDEX IF NOT EXISTS idx_menu_items_active_avail ON menu_items (restaurant_id, is_active, is_available);`
  - Add `CREATE INDEX IF NOT EXISTS idx_tables_active ON tables (restaurant_id, is_active);`
- **PATTERN**: `supabase/migrations/0002_core_domain_tables.sql:31-96`
- **GOTCHA**: Keep migration idempotent (`IF NOT EXISTS`) and compatible with `app_api_user` (`tables` and `menu_items` already have `FORCE ROW LEVEL SECURITY` and `GRANT SELECT, INSERT, UPDATE, DELETE TO app_api_user`).
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api` (or `npx tsc --noEmit` if DB URL is offline)
- **SATISFIES**: AC #1, #2, #3, #5

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Extend `API_PATHS` with `ADMIN_OUTLET`, `ADMIN_TABLES`, `ADMIN_MENU_CATEGORIES`, `ADMIN_MENU_ITEMS`, `KITCHEN_MENU_ITEMS`, `MENU_ITEMS_AVAILABILITY`, `MENU_PUBLIC`, `MENU_SEARCH`.
  - Add `DietaryTag`, `OutletDto`, `TableDto`, `MenuCategoryDto`, `MenuItemDto`, `PublicMenuItemDto`, `PublicMenuResponse`, `MenuSearchResponse`, `UpdateOutletRequest`, `CreateTableRequest`, `UpdateTableRequest`, `CreateMenuCategoryRequest`, `UpdateMenuCategoryRequest`, `CreateMenuItemRequest`, `UpdateMenuItemRequest`, `VerifyAllergensRequest`, `ToggleAvailabilityRequest`, `AvailabilityCheckResult`.
- **PATTERN**: `packages/shared/src/index.ts:33-113`
- **GOTCHA**: Export all types from `packages/shared/src/index.ts` and rebuild `@restaurant/shared` before typechecking `@restaurant/api` or `@restaurant/web`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared && npm run typecheck --workspace=@restaurant/shared`
- **SATISFIES**: AC #1, #2, #3, #4

### CREATE apps/api/src/modules/setup/setup.service.ts

- **IMPLEMENT**:
  - `SetupServiceError` class (`code`, `message`, `statusCode`).
  - `SetupService` with `getOutletAndTables(restaurantId)`, `updateOutlet(restaurantId, actorStaffId, { name })`, `createTable(restaurantId, actorStaffId, { tableNumber, assignedWaiterId })`, `updateTable(restaurantId, actorStaffId, tableId, { tableNumber, assignedWaiterId })`, `regenerateQrToken(restaurantId, actorStaffId, tableId)`, `deactivateTable(restaurantId, actorStaffId, tableId)`.
  - Derive `activeTableCount` from `COUNT(*) FILTER (WHERE is_active = true)` on `tables`; update stored `outlets.table_count = GREATEST(activeTableCount, 1)` in the **same transaction** as any table create/reactivate/deactivate. Keep `outlets.table_count` strictly display-only (never use it for permissions, limits, or business logic), and return the exact `activeTableCount` (which can be `0`) in `OutletDto`.
  - Validate `assignedWaiterId` (if non-null): query `staff_memberships` inside `withTenantTransaction` and require `is_active = true` and `role = 'waiter'`.
  - Generate `qr_token` via `crypto.randomBytes(24).toString("base64url")`.
  - Record `audit_events` for `outlet.updated`, `table.created`, `table.updated`, `table.qr_regenerated`, `table.deactivated`.
- **PATTERN**: `apps/api/src/auth/staff-auth.service.ts:340-412` and `apps/api/src/db/tenant-context.ts:12-38`
- **IMPORTS**: `node:crypto`, `pg`, `@restaurant/shared`
- **GOTCHA**: `outlets.table_count` in `0001_tenant_foundation.sql` has `CHECK (table_count > 0 AND table_count <= 200)`. Writing `GREATEST(activeTableCount, 1)` inside the same transaction prevents violating the `CHECK` constraint when the last table is deactivated (`0` active tables), while `OutletDto.activeTableCount` reports `0`. Note in a comment that `outlets.table_count` can be relaxed/dropped in a later migration.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #5

### CREATE apps/api/src/modules/setup/setup.routes.ts

- **IMPLEMENT**:
  - `createSetupRouter(pool)`: all routes gated by `requireStaffAuth(pool)` + `requireRole("admin")`.
  - `GET /api/admin/outlet`, `PATCH /api/admin/outlet`
  - `GET /api/admin/tables`, `POST /api/admin/tables`, `PATCH /api/admin/tables/:tableId`, `POST /api/admin/tables/:tableId/regenerate-qr`, `POST /api/admin/tables/:tableId/deactivate`
- **PATTERN**: `apps/api/src/auth/staff.routes.ts:1-86`
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #5

### CREATE apps/api/src/modules/menu/menu-search.ts

- **IMPLEMENT**:
  - `normalizeMenuText(value: string): string`: NFKD normalize, strip combining marks (`[\u0300-\u036f]`), lowercase, strip punctuation (`[^\p{L}\p{N}\s]/gu`), collapse whitespace, trim.
  - `validateAndNormalizeAliases(aliases: unknown): string[]`: enforce max 15 aliases, each non-empty after normalization and <= 40 chars, deduplicated. Throw `MenuServiceError` (400) if limits exceeded.
  - `searchAvailableMenuItems(items, query, excludeAllergens?)`:
    - Filter to `item.isActive && item.isAvailable`.
    - If `excludeAllergens?.length`, exclude any item where `!item.allergenVerified` OR any normalized tag in `item.allergenTags` matches `excludeAllergens`.
    - Score deterministically: `1` = exact match on normalized `nameEn`/`nameHi`/`nameBn` or any `searchAliases`; `2` = prefix match on any name or alias; `3` = contains match on any name or alias (or description). Return all matching items sorted by rank then `nameEn`.
- **PATTERN**: Pure deterministic module (zero external AI calls).
- **GOTCHA**: Never treat unverified allergen tags as safe; always exclude `!item.allergenVerified` when an allergen filter is active.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #2, #3, #6

### CREATE apps/api/src/modules/menu/menu.service.ts

- **IMPLEMENT**:
  - `MenuServiceError` class (`code`, `message`, `statusCode`).
  - `listAdminMenu(restaurantId)` & `listKitchenMenu(restaurantId)` & `getPublicMenu(restaurantIdOrSlug, excludeAllergens?)` & `searchPublicMenu(restaurantIdOrSlug, query, excludeAllergens?)`.
  - `createCategory`, `updateCategory` (with `audit_events`).
  - `createMenuItem` (always `allergen_verified = false`, validates `searchAliases`, writes `audit_events`).
  - `updateMenuItem`: if any of `nameEn`, `nameHi`, `nameBn`, `descriptionEn`, `descriptionHi`, `descriptionBn`, or `allergenTags` changes, automatically reset `allergen_verified = false`, `allergen_verified_by = null`, `allergen_verified_at = null`. Write `audit_events`.
  - `verifyItemAllergens(restaurantId, kitchenStaffId, itemId, { allergenTags, verified })`: updates `allergen_tags`, `allergen_verified`, `allergen_verified_by`, `allergen_verified_at`, writes `audit_events`.
  - `toggleItemAvailability(restaurantId, actorStaffId, itemId, isAvailable)`: updates `is_available`, writes `audit_events`.
  - `assertItemsAvailable(client: QueryableClient, restaurantId: string, itemIds: string[]): Promise<void>`:
    - Uses **only** the `QueryableClient` it receives — must NOT open its own connection and must NOT `BEGIN`, `COMMIT`, or `ROLLBACK` (the caller owns the transaction; RO-06 calls it inside the order-creation transaction right before inserting order items).
    - De-duplicates `itemIds` and requires at least one ID (throws `MenuServiceError` 400 if empty).
    - Locks checked rows with `SELECT id, is_active, is_available FROM menu_items WHERE restaurant_id = $1 AND id = ANY($2::uuid[]) FOR SHARE` so concurrent admin/kitchen sold-out updates wait or reject cleanly before the order insert.
    - Checks every unique ID exists in `restaurantId`, has `is_active = true` (not deleted/inactive), and `is_available = true`.
    - Throws a typed `ItemsUnavailableError` (extending `MenuServiceError`, HTTP 409) containing `failedItems: Array<{ itemId: string; reason: "not_found" | "inactive" | "sold_out" }>` and `failedItemIds: string[]`, not just a boolean.
- **PATTERN**: `apps/api/src/db/tenant-context.ts:12-38` and `apps/api/src/auth/staff-auth.service.ts:355-361`
- **GOTCHA**: For public `GET /api/menu` and `GET /api/menu/search`, resolve `restaurantId` from `restaurantSlug` using a narrow `SELECT id FROM restaurants WHERE slug = $1 AND is_active = true` or `restaurantId` inside `withTenantTransaction`. Never return `is_available = false` or `is_active = false` items on guest endpoints.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2, #3, #4, #5, #6

### CREATE apps/api/src/modules/menu/menu.routes.ts

- **IMPLEMENT**:
  - Admin routes (`requireStaffAuth` + `requireRole("admin")`): `GET/POST /api/admin/menu/categories`, `PATCH /api/admin/menu/categories/:categoryId`, `GET/POST /api/admin/menu/items`, `PATCH /api/admin/menu/items/:itemId`.
  - Kitchen routes (`requireStaffAuth` + `requireRole("kitchen")`): `GET /api/kitchen/menu/items`, `PATCH /api/kitchen/menu/items/:itemId/allergens`.
  - Shared availability route (`requireStaffAuth` + `requireRole("admin", "kitchen")`): `PATCH /api/menu/items/:itemId/availability`.
  - Public guest routes: `GET /api/menu`, `GET /api/menu/search`.
- **PATTERN**: `apps/api/src/auth/staff.routes.ts:1-86`
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #2, #3, #4, #5

### UPDATE apps/api/src/app.ts

- **IMPLEMENT**:
  - Instantiate `SetupService` and `MenuService` when `deps.pool` is present, and mount `createSetupRouter(deps.pool, setupService)` and `createMenuRouter(deps.pool, menuService)`.
- **PATTERN**: `apps/api/src/app.ts:47-65`
- **VALIDATE**: `npm run build --workspace=@restaurant/api && npm run typecheck --workspace=@restaurant/api`
- **SATISFIES**: AC #1, #5

### UPDATE apps/web/src/app/globals.css

- **IMPLEMENT**:
  - Align CSS custom properties with Stitch `DineQR Ordering Web App` tokens (`--bg: #FCF9F4`, `--primary: #00442E`, `--secondary: #994700`, `--veg: #1B7A3D`, `--non-veg: #B42318`, `--jain: #994700`, `--ok: #146C43`, `--warn: #BA1A1A`) while preserving existing `.container`, `.card`, `.badge`, `.btn` classes.
- **PATTERN**: `apps/web/src/app/globals.css:1-130`
- **VALIDATE**: `npm run build --workspace=@restaurant/web`
- **SATISFIES**: Stitch `A1`/`A2` visual consistency

### CREATE apps/web/src/features/admin/setup/AdminTablesPanel.tsx & UPDATE apps/web/src/app/admin/setup/page.tsx

- **IMPLEMENT**:
  - `AdminTablesPanel.tsx`: Outlet name editor + read-only `activeTableCount` display (never display stored `outlets.table_count`); create table form (`tableNumber`, optional active `waiter` select); table list with waiter reassignment dropdown, QR link preview + "Regenerate QR" with explicit confirmation warning, and "Deactivate" button.
  - Update `apps/web/src/app/admin/setup/page.tsx` to render navigation link to `/admin/menu`, `AdminStaffPanel`, and `AdminTablesPanel`.
- **PATTERN**: `apps/web/src/features/staff-auth/AdminStaffPanel.tsx:1-143`
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/web`
- **SATISFIES**: AC #1, #5

### CREATE apps/web/src/features/admin/menu/AdminMenuPanel.tsx & apps/web/src/app/admin/menu/page.tsx

- **IMPLEMENT**:
  - `AdminMenuPanel.tsx`: Category list + create/edit/toggle active (EN/HI/BN names, `sortOrder`); Menu Item list with category filter + availability toggle (`Sold Out`); create/edit item form with EN/HI/BN names & descriptions, price (₹), prep minutes, dietary tag, `searchAliases` (validated max 15, max 40 chars), and `allergenTags` (with notice that admin edits mark allergens unverified until kitchen verifies).
  - `apps/web/src/app/admin/menu/page.tsx`: Page wrapper with link back to `/admin/setup`.
- **PATTERN**: `apps/web/src/features/staff-auth/AdminStaffPanel.tsx:1-143`
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/web`
- **SATISFIES**: AC #1, #2, #3, #4, #6

### CREATE apps/web/src/features/kitchen/KitchenAllergensPanel.tsx & apps/web/src/app/kitchen/allergens/page.tsx

- **IMPLEMENT**:
  - Focused kitchen-only view listing active menu items, current `allergenTags`, verification status (`Verified by <staffId/name> at <time>` or `Unverified`), inline tag editor + "Verify Allergens" button (`PATCH /api/kitchen/menu/items/:itemId/allergens`), and "Sold Out / Available" toggle (`PATCH /api/menu/items/:itemId/availability`).
- **PATTERN**: `apps/web/src/features/staff-auth/AdminStaffPanel.tsx:1-143`
- **VALIDATE**: `npm run build --workspace=@restaurant/web && npm run typecheck --workspace=@restaurant/web`
- **SATISFIES**: AC #3, #4

### CREATE apps/api/src/modules/setup/setup.test.ts & apps/api/src/modules/menu/menu.test.ts

- **IMPLEMENT**:
  - `setup.test.ts`: Test waiter role/active/tenant validation, QR token uniqueness, table deactivation (no hard delete), and `activeTableCount` + `outlets.table_count = max(activeTableCount, 1)` across: zero active tables, deactivating the last table, reactivating a table, and a new outlet (verifying none violate the `CHECK (table_count > 0)` constraint).
  - `menu.test.ts`: Test admin item creation (`allergenVerified = false`), reset of `allergenVerified` when name/description/tags change, kitchen-only allergen verification (`403` for admin), sold-out toggle by admin and kitchen, public `GET /api/menu` omitting sold-out/inactive items, deterministic Hinglish search (`exact > prefix > contains`) + unverified allergen exclusion, and `assertItemsAvailable(client, restaurantId, itemIds)` covering: `SELECT ... FOR SHARE` query usage, rollback of a failed order transaction, sold-out item toggled during the transaction, another restaurant's item, duplicate IDs, empty IDs, and a deleted/inactive item (asserting typed `ItemsUnavailableError` with `failedItems` and reasons).
- **PATTERN**: `apps/api/src/auth/staff-auth.test.ts`
- **VALIDATE**: `npm run build && npm run typecheck && npm run test`
- **SATISFIES**: AC #1–#6

---

## TESTING STRATEGY

### Unit Tests

- Node built-in test runner (`node --test dist/**/*.test.js`) with mocked `Pool` / `QueryableClient` and `http.createServer(app)` integration assertions mirroring `staff-auth.test.ts`.
- Verify every role boundary (`admin` vs `kitchen` vs `waiter` vs unauthenticated), every `audit_events` write, and every edge case in `menu-search.ts` and `assertItemsAvailable`.

### Integration Tests

- Supertest-free HTTP roundtrip tests against `createApp(config, { pool })` verifying status codes (`200`, `201`, `400`, `401`, `403`, `404`), CSRF `Origin` checks, and response DTO shapes.

### Edge Cases

- Assigning an inactive staff member, a `kitchen` user, or a `waiter` from another restaurant to a table -> `400`/`404`.
- Admin editing only `description_hi` or `name_en` on a verified item -> resets `allergen_verified = false`.
- `search_aliases` > 15 items or > 40 chars -> `400` validation error.
- Diacritics/punctuation in Hinglish query (e.g. `"Panéer Tikka!"`) matching `"paneer tikka"` alias -> exact match.
- `assertItemsAvailable(client, restaurantId, itemIds)` with mix of valid, sold-out, inactive, and foreign-restaurant IDs -> throws `ItemsUnavailableError` with `failedItems` (each with `itemId` and `reason`) and `failedItemIds`.

---

## VALIDATION COMMANDS

### Level 1: Syntax & Style

```bash
npm run typecheck
```

### Level 2: Unit Tests

```bash
npm run build && npm run test
```

### Level 3: Integration Tests

```bash
npm run db:migrate --workspace=@restaurant/api
```

### Level 4: Manual Validation

1. Start `npm run dev` and log in at `/staff/login` as `admin`.
2. Open `/admin/setup`: rename outlet, create 2 tables, assign an active waiter, regenerate QR (confirm warning), deactivate 1 table, verify derived active table count updates.
3. Open `/admin/menu`: create a category and item with EN/HI/BN names, Hinglish `search_aliases`, and `allergen_tags`; confirm it shows `Unverified`.
4. Log in as `kitchen`, open `/kitchen/allergens`, verify the item's allergens and toggle sold out; verify `GET /api/menu` omits the sold-out item.

---

## ACCEPTANCE CRITERIA

- [ ] Admin can create/edit menu categories and items, set prices and prep times, and mark items sold out (`admin` and `kitchen`).
- [ ] Menu names/descriptions support English, Hindi, and Bengali; `search_aliases` supports deterministic Hinglish matching (`exact -> prefix -> contains`).
- [ ] Admin edits to tags, name, or description reset `allergen_verified = false`; only `kitchen` can set `allergen_verified = true` (with verifier ID + timestamp), and unverified items are excluded from allergen filters.
- [ ] Guest-facing `GET /api/menu` omits sold-out/inactive items; `MenuService.assertItemsAvailable` blocks unavailable/inactive/foreign items.
- [ ] Outlet name, table CRUD, waiter assignment (active + `waiter` + same restaurant), QR regeneration, and table deactivation work and write `audit_events`.
- [ ] All `npm run build`, `npm run typecheck`, and `npm run test` checks pass with zero errors.

---

## COMPLETION CHECKLIST

- [ ] All tasks completed in order
- [ ] Each task validation passed immediately
- [ ] All validation commands executed successfully
- [ ] Full test suite passes
- [ ] No linting or type checking errors
- [ ] Acceptance criteria all met

---

## OPEN QUESTIONS / ASSUMPTIONS

- Assumed — Public `GET /api/menu` and `GET /api/menu/search` accept `restaurantSlug` (or `restaurantId`) as a query parameter for RO-04 testing before RO-05 guest table sessions exist; RO-05/RO-06 can also resolve `restaurantId` from the guest table session.
- Assumed — `audit_events` for menu/setup edits are verified in unit tests via SQL query assertions; a dedicated admin audit log viewer UI is deferred to RO-13.

## NOTES (open canvas)

- Stitch `get_screen` / `download_file` succeeds when invoked for one screen at a time (`A1`: `node_3517742764326091614`, `A2`: `node_16902666786702845759`). Both screens use the `DineQR` / `Amara Bistro` warm-editorial palette (`#00442E` primary, `#FCF9F4` background, `#994700` secondary, `#1B7A3D` veg, `#B42318` non-veg).
- `MenuService.assertItemsAvailable(client: QueryableClient, restaurantId, itemIds)` uses only the passed `QueryableClient` with `SELECT ... FOR SHARE` so RO-06 can call it inside the same PostgreSQL transaction that creates the `orders` row.

## AMENDMENTS

- (none yet)
