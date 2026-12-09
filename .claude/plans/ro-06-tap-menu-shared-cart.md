# Feature: RO-06 — Deliver the tap-to-order menu and concurrency-safe controller cart [DRAFT — Single-Controller]

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-06), `restaurant-ordering-architecture-updated` (§§4–6, §8), `0002_core_domain_tables.sql`, and the RO-04/RO-05 seams (`MenuService.assertItemsAvailable`, `requireGuestAuth`).

## Feature Description

Deliver the controller-only tap-to-order menu (`/table/menu`) and concurrency-safe table cart (`/table/cart`) with optimistic version control, server-stored single-use proposals, and atomic idempotent batch submission:
- **Controller-Only Menu Browsing (`/table/menu`, `GET /api/menu`):** Only the table's controlling guest (`requireGuestAuth` validating `table_sessions.controller_token_hash`) can browse categories, dish names/descriptions in English/Hindi/Bengali, prices, prep times, dietary tags, and kitchen-verified allergen badges/filters. Sold-out and inactive items are omitted.
- **Single-Controller Table Cart (`/table/cart`, `/api/cart/**`):**
  - One `'open'` `shared_carts` row per `table_session_id`, owned by the session's controller (created lazily when the first item is added, not at submit time).
  - `shared_cart_items` keys rows by `(cart_id, menu_item_id, notes)` with `notes` normalized (`''` when empty) so different notes never merge. Quantity limits: max `20` per row and max `50` total items per cart.
  - Waiters/admins can edit or remove any unsent item via a staff endpoint (`PATCH/DELETE /api/tables/:tableId/cart/items/:cartItemId`), logged to `audit_events`.
  - Every mutation (`add`, `update`, `remove`, `apply-proposal`, `submit`) requires `expectedVersion`, increments `shared_carts.version` in the same transaction, and rejects stale versions with `409 CART_VERSION_CONFLICT` including `{ latestCart }` (message: `"The cart changed. Review it and try again."`).
- **Server-Stored Cart Proposals (`POST /api/cart/proposals`, `POST /api/cart/apply-proposal`):**
  - Proposals are stored on the server (`cart_proposals`) with an ID, 10-minute expiry, `base_cart_version`, and `table_session_id`.
  - Only the session's controller can apply it; the server applies the saved operations (ignoring any modified body from the browser), checks `expectedVersion` and `MenuService.assertItemsAvailable(client, restaurantId, itemIds)`, never includes allergen-safety claims, and is single-use (re-applying returns the prior result with no change).
- **Atomic Batch Submit (`POST /api/cart/submit`):**
  - Before ordering, the UI displays once: *"Once preparation starts, your order cannot be cancelled."* and prompts *"Does anyone at the table have allergies?"*.
  - Single transaction: checks `idempotencyKey` first, locks `shared_carts` `FOR UPDATE`, verifies `expectedVersion`, rejects empty carts, calls `MenuService.assertItemsAvailable(client, restaurantId, itemIds)` (`SELECT ... FOR SHARE`), computes server-side prices + GST (5% / 500 bps) + totals, inserts `orders` (`status = 'Allergy check pending'` if allergy declared, else `'Sent'`, `allergy_hold = true/false`) + `order_items` snapshots + temporary `allergy_declarations` (never logged or included in analytics), locks `shared_carts.status = 'submitted'`, and emits a post-commit `CartEventListener` hook for RO-08.

## User Story

As the controlling guest at a dine-in table
I want to browse the menu, manage our table cart, confirm proposed changes, declare any allergies, and submit an order batch safely
So that our table never gets duplicate orders, stale price surprises, or unverified allergen risks.

## Out of Scope / Non-Goals

- Not included: Multi-guest shared cart or per-guest item ownership (removed under the single-controller model).
- Not included: Waiter order acceptance, kitchen ticket creation, or admin cancellation (deferred to **RO-07**).
- Not included: Real-time WebSocket push (deferred to **RO-08**; RO-06 provides post-commit `CartEventListener` hooks).
- Not included: AI chat ordering UI/adapter (deferred to **RO-09**; RO-09 will reuse `POST /api/cart/proposals` and `POST /api/cart/apply-proposal`).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0006_single_controller_and_carts.sql`, `packages/shared/src/index.ts`, `apps/api/src/modules/carts/**`, `apps/api/src/app.ts`, `apps/web/src/app/table/menu/**`, `apps/web/src/app/table/cart/**`

---

## STEP-BY-STEP TASKS

### CREATE supabase/migrations/0006_single_controller_and_carts.sql

- **IMPLEMENT**:
  - `ALTER TABLE table_sessions ADD COLUMN IF NOT EXISTS controller_token_hash text, ADD COLUMN IF NOT EXISTS controller_claimed_at timestamptz, ADD COLUMN IF NOT EXISTS controller_revoked_at timestamptz;`
  - Update `app.lookup_table_by_qr_token` (returning `has_controller`) and `app.lookup_guest_session_by_token_hash` (authenticating via `table_sessions.controller_token_hash` where `status = 'active' AND controller_revoked_at IS NULL`).
  - `CREATE UNIQUE INDEX IF NOT EXISTS uq_shared_carts_open_session ON shared_carts (restaurant_id, table_session_id) WHERE status = 'open';`
  - `CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_cart_id ON orders (restaurant_id, cart_id) WHERE cart_id IS NOT NULL;`
  - Add `subtotal_paise`, `tax_paise`, `total_paise` to `orders`; add `gst_rate_bps`, `gst_paise` to `order_items`.
  - `CREATE TABLE IF NOT EXISTS shared_cart_items` with `UNIQUE (restaurant_id, cart_id, menu_item_id, notes)`, `CHECK (quantity > 0 AND quantity <= 20)`, `FORCE ROW LEVEL SECURITY`, `tenant_isolation`, `GRANT SELECT, INSERT, UPDATE, DELETE TO app_api_user`.
  - `CREATE TABLE IF NOT EXISTS cart_proposals` with `FORCE ROW LEVEL SECURITY`, `tenant_isolation`, `GRANT SELECT, INSERT, UPDATE, DELETE TO app_api_user`.
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Update `GuestJoinInfoResponse` (`hasController: boolean`) and `GuestSessionDto` (drop `cartMemberId` / `isPrimary`).
  - Add `API_PATHS`: `CART_CURRENT`, `CART_ITEMS`, `CART_PROPOSALS`, `CART_APPLY_PROPOSAL`, `CART_SUBMIT`, plus `TableCartItemDto`, `TableCartDto`, `CartProposalDto`, `OrderItemDto`, `OrderDto`, `SubmitCartRequest`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared && npm run typecheck --workspace=@restaurant/shared`

### CREATE apps/api/src/modules/carts/carts.service.ts & carts.routes.ts & UPDATE app.ts

- **IMPLEMENT**:
  - `getOpenCart`, `addItem`, `updateItem`, `removeItem`, `staffUpdateItem`, `staffRemoveItem` (with `audit_events`), `createProposal`, `applyProposal`, `submitCart`.
  - Enforce `expectedVersion` (`409 CART_VERSION_CONFLICT` with `latestCart`), `MenuService.assertItemsAvailable(client, restaurantId, itemIds)`, server-side prices + 5% GST, and `idempotencyKey`.
- **VALIDATE**: `npm run build --workspace=@restaurant/api && npm run typecheck --workspace=@restaurant/api`

### CREATE Frontend `/table/menu` and `/table/cart` & UPDATE `/join` and `/waiter`

- **IMPLEMENT**:
  - Update `GuestJoinCard.tsx` (`/join`) to show *"This table is already being ordered by another guest. Please ask them or call a waiter."* when `hasController` or `409 TABLE_ALREADY_CONTROLLED`.
  - Update `WaiterTablesPanel.tsx` (`/waiter`) with **Transfer / Revoke Control**.
  - Build `TapMenuPanel.tsx` (`/table/menu`) and `TableCartPanel.tsx` (`/table/cart`) with allergy prompt *"Does anyone at the table have allergies?"*, cancellation notice *"Once preparation starts, your order cannot be cancelled."*, conflict reload prompt, and proposal confirmation.
- **VALIDATE**: `npm run build --workspace=@restaurant/web && npm run typecheck --workspace=@restaurant/web`

### CREATE & UPDATE Tests (`carts.test.ts`, `guest-join.test.ts`, `table-sessions.test.ts`)

- **IMPLEMENT**:
  - Two phones joining at once (first wins, second blocked)
  - Second device blocked with exact message & no menu/cart access
  - Controller handover (audit log, old controller cookie rejected)
  - Table move keeping control (controller cookie stays valid, reflects new table)
  - Stale cart version (`409 CART_VERSION_CONFLICT` with latest cart)
  - Double submit (concurrent submits with different keys -> 1 order; retry with same key -> same order)
  - Unavailable item at submit (`assertItemsAvailable` blocks & rolls back)
  - Replacement code collision retry against another active code
  - Restored allergy-held order (`status = 'Allergy check pending'`, `allergy_hold = true`, zero `kitchen_tickets` rows, stays out of kitchen until waiter check)
- **VALIDATE**: `npm run build && npm run typecheck && npm run test`

## OPEN QUESTIONS / ASSUMPTIONS

- Proposed — Keep `cart_members` table in `0002_core_domain_tables.sql` unused (no writes/reads) rather than dropping it mid-prototype, to avoid breaking any existing FK references until a cleanup migration.
- Proposed — When a waiter clicks **Transfer / Revoke Control**, revoke the current `controller_token_hash` immediately so any guest at the table can scan + enter the 4-digit code (and phone) to claim control, rather than requiring the waiter to type the next guest's phone number on the waiter's device.
