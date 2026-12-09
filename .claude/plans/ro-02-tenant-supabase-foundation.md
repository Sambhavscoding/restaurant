# Feature: RO-02 — Create tenant-safe Supabase schema and access foundation

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-02), `restaurant-ordering-architecture-updated` (§§3–4, data safeguards), and the existing RO-01 codebase.

## Feature Description

Add the reproducible PostgreSQL/Supabase migration workflow, the multi-tenant restaurant/outlet ownership schema (with paths for all core Version 1 entities), row-level security (RLS) policies that enforce `restaurant_id` isolation, and a transaction-scoped PostgreSQL persistence adapter in `apps/api` using TLS and a restricted non-`BYPASSRLS` database role.

## User Story

As a backend developer building on RO-01
I want a tenant-safe PostgreSQL/Supabase schema, migration workflow, and transaction-scoped DB adapter
So that every subsequent feature (staff auth, menu, tables, carts, orders, billing, loyalty, audit) persists data with strict restaurant isolation at both the API and database layers.

## Problem Statement

RO-01 intentionally omitted database connectivity. Before implementing staff accounts (RO-03), menu/tables (RO-04/RO-05), or orders/billing (RO-06–RO-11), the system needs:
1. Reproducible standard PostgreSQL migrations for `supabase/migrations/`.
2. Strict `restaurant_id` tenant scoping via composite foreign keys and forced RLS policies.
3. A transaction-pooler-safe DB adapter (`pg`) that sets `app.current_restaurant_id` locally per transaction (`is_local = true`) and never relies on session state, `LISTEN/NOTIFY`, or a `BYPASSRLS` / service-role key for routine API queries.

## Solution Statement

- **Migrations (`supabase/migrations/`):** Standard PostgreSQL SQL migrations compatible with both `supabase db push` and a built-in Node `pg` migration runner (`npm run db:migrate --workspace=@restaurant/api` using `SUPABASE_DIRECT_URL`).
- **Tenant Isolation:** Every restaurant-owned table includes `restaurant_id uuid NOT NULL`, composite unique keys `(restaurant_id, id)` for tenant-safe foreign keys, `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`, and policies checking `restaurant_id = nullif(current_setting('app.current_restaurant_id', true), '')::uuid`.
- **Restricted App Role:** Migration creates/documents a non-superuser, `NOBYPASSRLS` application role (`app_api_user`) for `SUPABASE_DB_URL` (transaction pooler, port 6543, TLS enabled), while `SUPABASE_DIRECT_URL` (session/direct, port 5432) is used only for migrations.
- **Persistence & Policy Adapter (`apps/api/src/db/`, `apps/api/src/policies/`):**
  - `apps/api/src/db/pool.ts`: TLS-configured `pg.Pool` (small pool, e.g. `max: 5` for Render free tier).
  - `apps/api/src/db/tenant-context.ts`: `withTenantTransaction(pool, restaurantId, fn)` helper that begins a transaction, executes `SELECT set_config('app.current_restaurant_id', $1, true)`, runs `fn(client)`, and commits/rolls back.
  - `apps/api/src/policies/tenant-policy.ts`: Backend tenant-scope guard (`assertTenantContext`) and automated RLS cross-tenant allow/deny verification suite.

## Out of Scope / Non-Goals

- Not included: Frontend screens (no UI changes needed for RO-02).
- Not included: Staff OTP login, session cookies, or Resend integration (RO-03).
- Not included: Seeding dummy menu/table data or CRUD endpoints (RO-04, RO-05).
- Not included: Querying Supabase inside `/health` or `/api/health` (must remain `databaseQueried: false` per RO-01).

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: Medium
**Primary Systems Affected**: `supabase/migrations/**`, `apps/api/src/db/**`, `apps/api/src/policies/**`, `apps/api/src/config/env.ts`, `packages/shared/src/index.ts`
**Dependencies**: `pg`, `@types/pg`

## Related Work

**Implements**: `RO-02` in [restaurant-qr-ordering.md](../../restaurant-qr-ordering.md) · **Epic**: [restaurant-ordering-architecture-updated](../../restaurant-ordering-architecture-updated) (§§3–4)
**Back-references**: [ro-01-prototype-skeleton.md](.claude/plans/ro-01-prototype-skeleton.md) — reuses `ApiConfig` in `apps/api/src/config/env.ts`.
**Forward-references**: RO-03 (Staff Auth), RO-04 (Menu Admin), RO-05 (Table Sessions), RO-10 (Billing), RO-11 (Loyalty), RO-13 (Audit).

---

## CONTEXT REFERENCES

### Relevant Codebase Files

- `apps/api/src/config/env.ts` (lines 1–61) — Extend `ApiConfig` with `supabaseDirectUrl` (for migrations) and `supabaseSslRejectUnauthorized` alongside `supabaseDbUrl`.
- `apps/api/.env.example` — Document `SUPABASE_DB_URL` (transaction pooler) and `SUPABASE_DIRECT_URL` (direct/session for migrations).
- `apps/api/package.json` — Add `pg`, `@types/pg`, and `db:migrate` / `db:verify-rls` scripts.
- `packages/shared/src/index.ts` — Add shared `RestaurantId` / `TenantContext` type aliases if needed by API & future modules.

### New Files to Create

- `supabase/migrations/0001_tenant_foundation.sql` — `restaurants`, `outlets`, `app_api_user` role grants, helper function `current_restaurant_id()`, and RLS policies.
- `supabase/migrations/0002_core_domain_tables.sql` — Core tables with `restaurant_id`, composite `(restaurant_id, id)` tenant-safe FKs, and forced RLS for: `tables`, `table_sessions`, `staff_memberships`, `menu_categories`, `menu_items`, `shared_carts`, `cart_members`, `orders`, `order_items`, `allergy_declarations`, `kitchen_tickets`, `service_requests`, `bills`, `payment_attempts`, `payment_webhook_events`, `primary_diners`, `loyalty_card_offers`, `loyalty_cards`, `stamp_ledger_entries`, `reward_redemptions`, `ratings`, `marketing_consents`, `audit_events`.
- `apps/api/src/db/pool.ts` — TLS `pg.Pool` factory for transaction pooler (no session state, no `LISTEN/NOTIFY`).
- `apps/api/src/db/tenant-context.ts` — `withTenantTransaction` & `withSystemTransaction` helpers.
- `apps/api/src/db/migrate.ts` — Reproducible SQL migration runner (`schema_migrations` tracking table, runs in order via `SUPABASE_DIRECT_URL`).
- `apps/api/src/policies/tenant-policy.ts` — Backend tenant-scope assertion helper.
- `apps/api/src/policies/rls-check.test.ts` — Automated unit + integration tests (unit tests for `withTenantTransaction` / `assertTenantContext`, plus live DB RLS cross-tenant allow/deny test that runs when `SUPABASE_DB_URL` is configured).

---

## IMPLEMENTATION PLAN

All upstream decisions (Supabase Postgres, transaction pooler + TLS, no `LISTEN/NOTIFY`, no service-role key for routine queries, `restaurant_id` on every owned row, forced RLS, and core entity list) are settled in Architecture §§3–4.

### Phase 1: Environment & Dependencies
- Add `pg` and `@types/pg` to `apps/api/package.json`.
- Update `apps/api/src/config/env.ts` and `apps/api/.env.example` with `SUPABASE_DIRECT_URL` and `SUPABASE_SSL_REJECT_UNAUTHORIZED`.

### Phase 2: Standard PostgreSQL Migrations & RLS
- Create `supabase/migrations/0001_tenant_foundation.sql` (extensions, `restaurants`, `outlets`, `current_restaurant_id()`, `app_api_user` role).
- Create `supabase/migrations/0002_core_domain_tables.sql` (all core Version 1 tables with `restaurant_id`, composite `(restaurant_id, id)` FKs, indexes, `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and tenant isolation policies).

### Phase 3: Persistence Adapter & Migration Runner
- Create `apps/api/src/db/pool.ts` (TLS pool, `max: 5`, `idleTimeoutMillis: 30000`).
- Create `apps/api/src/db/tenant-context.ts` (`withTenantTransaction` setting `app.current_restaurant_id` locally via `set_config(..., true)`).
- Create `apps/api/src/db/migrate.ts` (`db:migrate` script).
- Create `apps/api/src/policies/tenant-policy.ts`.

### Phase 4: Automated Policy Checks & Verification
- Create `apps/api/src/policies/rls-check.test.ts` verifying:
  1. `assertTenantContext` rejects missing/invalid `restaurantId`.
  2. `withTenantTransaction` sets transaction-local `app.current_restaurant_id` and rolls back on error.
  3. (When `SUPABASE_DB_URL` is set) Cross-restaurant `SELECT` / `INSERT` / `UPDATE` / `DELETE` are denied by PostgreSQL RLS under `app_api_user`, while same-restaurant queries succeed.
- Verify `/health` and `/api/health` still do not query Supabase (`databaseQueried: false`).

---

## VALIDATION COMMANDS

```bash
npm run build
npm run typecheck
npm run test
# When Supabase test project env is configured:
npm run db:migrate --workspace=@restaurant/api
```

---

## ACCEPTANCE CRITERIA

- [ ] Migrations apply cleanly and roll forward reproducibly on a clean Supabase test project.
- [ ] Every restaurant-owned row carries `restaurant_id` with tenant-safe composite foreign keys.
- [ ] RLS policies with `FORCE ROW LEVEL SECURITY` deny cross-restaurant reads/writes in automated policy checks.
- [ ] Routine API access uses a non-`BYPASSRLS` role (`app_api_user`), never a service-role key.
- [ ] Backend connection pool uses TLS and does not rely on session state or `LISTEN/NOTIFY`.
- [ ] Schema covers tables, sessions, staff, menu, orders, bills, payment attempts, primary diners, loyalty, consent, and audit records.
- [ ] `/health` and `/api/health` remain database-free (`databaseQueried: false`).

---

## THIRD-PARTY SETUP NEEDED FOR RO-02 (Supabase)

Once RO-02 is implemented, you will need:
1. A free **Supabase** project.
2. Create the restricted `app_api_user` role (or run migration `0001` via the Supabase SQL Editor / `SUPABASE_DIRECT_URL` with the `postgres` role).
3. Put `SUPABASE_DB_URL` (Transaction Pooler, port `6543`, using `app_api_user`) in Render env vars, and `SUPABASE_DIRECT_URL` (Direct/Session connection, port `5432`) locally when running `db:migrate`.
