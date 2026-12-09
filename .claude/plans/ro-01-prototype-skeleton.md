# Feature: RO-01 — Establish the prototype application and deployment skeleton

The following plan is complete and grounded in the upstream PRD, Architecture, and Ticket Breakdown documents. All upstream decisions are inherited as fixed.

## Feature Description

Establish the single-application monorepo skeleton for the Restaurant QR Ordering & Loyalty System pitch prototype: a Next.js/TypeScript frontend (`apps/web`), a modular TypeScript Express API (`apps/api`), shared TypeScript contracts (`packages/shared`), environment configuration with prototype safety locks (`dummy` data, `test_only` payments), a non-database-querying `/health` and `/api/health` endpoint, a Vercel same-origin `/api/*` rewrite, and a Render free-tier deployment blueprint.

## User Story

As a developer building the pitch prototype
I want a clean, runnable Next.js + modular TypeScript API monorepo with Vercel rewrite and Render deployment config
So that all subsequent tickets (RO-02 through RO-15) can build on a verified, single-deployment foundation with same-origin cookies and prototype safety guards.

## Problem Statement

The workspace initially contained only planning documents (`restaurant-qr-ordering.md`, `restaurant-ordering-architecture-updated`, `restaurant-repeat-visits.prd.md`) with no application source, shared types, local dev scripts, or deployment configuration.

## Solution Statement

Create an npm-workspaces monorepo (`packages/shared`, `apps/api`, `apps/web`) using Node.js 20+ and TypeScript 5.7. Configure `apps/web/next.config.ts` to rewrite `/api/:path*` to `API_REWRITE_TARGET` so browser HTTP requests stay same-origin on Vercel, and configure `apps/api` as a single modular Express application with `render.yaml` for Render Free Tier deployment.

## Out of Scope / Non-Goals

- Not included: Supabase schema, migrations, or RLS policies (deferred to RO-02).
- Not included: Staff authentication, Resend OTP, or session cookies (deferred to RO-03).
- Not included: Menu/table/cart/order/billing/loyalty/AI modules (deferred to RO-04 through RO-14).
- Not included: Live payment credentials, production hosting, or microservices.

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: Low
**Primary Systems Affected**: Root workspace, `packages/shared`, `apps/api`, `apps/web`, `render.yaml`
**Dependencies**: `next`, `react`, `react-dom`, `express`, `cors`, `dotenv`, `typescript`, `tsx`, `concurrently`

## Related Work

**Implements**: `RO-01` in [restaurant-qr-ordering.md](../../restaurant-qr-ordering.md) · **Epic**: [restaurant-ordering-architecture-updated](../../restaurant-ordering-architecture-updated) (§§1–3, §11) & [restaurant-repeat-visits.prd.md](../../restaurant-repeat-visits.prd.md) (Architecture Hand-off)

**Back-references**: None (first ticket in dependency graph).
**Forward-references**: RO-02 (Tenant DB), RO-03 (Staff Auth), RO-04 (Menu Admin), RO-05 (Table Sessions).

---

## CONTEXT REFERENCES

### Relevant Codebase Files

- `restaurant-qr-ordering.md` (lines 15–28) — RO-01 scope, acceptance criteria, and suggested paths.
- `restaurant-ordering-architecture-updated` (lines 13–41, 84–99, 220–231) — Vercel rewrite + Render WebSocket layout, Cloudflare 10-minute `/health` ping without DB query, prototype dummy/test-only rules.
- `restaurant-repeat-visits.prd.md` (lines 178–181) — Architecture Hand-off.

### New Files Created

- `package.json`, `tsconfig.base.json`, `.gitignore`, `README.md`, `render.yaml`
- `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`, `packages/shared/src/index.test.ts`
- `apps/api/package.json`, `apps/api/tsconfig.json`, `apps/api/.env.example`, `apps/api/src/config/env.ts`, `apps/api/src/modules/health/health.routes.ts`, `apps/api/src/modules/prototype/prototype.routes.ts`, `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/src/app.test.ts`
- `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/.env.example`, `apps/web/next.config.ts`, `apps/web/src/lib/env.ts`, `apps/web/src/app/layout.tsx`, `apps/web/src/app/globals.css`, `apps/web/src/components/PrototypeHealthCard.tsx`, `apps/web/src/app/page.tsx`

### Patterns to Follow

- **Module Registration (`apps/api/src/app.ts`):** Each domain module exports a `create<Module>Router(config)` factory mounted in `createApp(config)`.
- **Environment Safety (`apps/api/src/config/env.ts`, `apps/web/src/lib/env.ts`):** Explicitly validate `APP_ENV`/`NODE_ENV` (`development | prototype | test`), `PROTOTYPE_DATA_MODE=dummy`, and `PAYMENT_MODE=test_only` at startup.
- **Test Runner:** Built-in `node:test` + `node:assert/strict` against compiled `dist/**/*.test.js`.

---

## IMPLEMENTATION PLAN

All upstream decisions in the PRD, Architecture, and RO-01 ticket are settled; no open questions remain for RO-01.

### Phase 1: Foundation (`packages/shared` & Root Workspace)
- Create root `package.json` with npm workspaces (`apps/*`, `packages/*`), `tsconfig.base.json`, and `.gitignore`.
- Create `@restaurant/shared` exporting `PROTOTYPE_MODES`, `API_PATHS`, `HealthResponse`, `PrototypeStatusResponse`, and `ApiErrorResponse`.

### Phase 2: Modular API (`apps/api`)
- Implement `loadApiConfig` in `apps/api/src/config/env.ts` enforcing prototype-only modes.
- Implement `createHealthRouter` (`GET /health`, `GET /api/health`) returning `databaseQueried: false`.
- Implement `createPrototypeRouter` (`GET /api/prototype/status`) and `createApp` / `server.ts`.

### Phase 3: Frontend & Rewrite (`apps/web`)
- Configure `next.config.ts` rewrite `/api/:path*` -> `${API_REWRITE_TARGET}/api/:path*`.
- Build `/` prototype shell page (`page.tsx` + `PrototypeHealthCard.tsx`) displaying prototype mode banner, live `/api/health` + `/api/prototype/status` check, and open gates.

### Phase 4: Deployment Blueprint & Verification
- Add `render.yaml`, `.env.example` templates, and `README.md`.
- Run `npm install`, `npm run build`, `npm run typecheck`, and `npm run test`.

---

## VALIDATION COMMANDS

### Level 1: Build & Typecheck
```bash
npm run build
npm run typecheck
```

### Level 2: Unit & HTTP Integration Tests
```bash
npm run test
```

### Level 3: Local Dev Verification
```bash
npm run dev
# Frontend: http://localhost:3000
# Direct API health: http://localhost:4000/health
# Rewritten API health: http://localhost:3000/api/health
```

---

## ACCEPTANCE CRITERIA

- [x] Frontend and API start locally through documented commands (`npm run dev`, `dev:web`, `dev:api`).
- [x] Vercel/Next.js rewrite forwards `/api/:path*` to the Render backend (`API_REWRITE_TARGET`).
- [x] Backend `/health` and `/api/health` endpoints do not query Supabase (`databaseQueried: false`).
- [x] Secrets are read from environment configuration and excluded via `.gitignore`.
- [x] Prototype configuration enforces `dummy` data and `test_only` payment mode.
- [x] No production host or live data configuration is silently selected.

---

## NOTES

- RO-01 was implemented and verified prior to generating this formal plan artifact (`npm run build`, `npm run typecheck`, and `npm run test` — 5/5 tests passing).
- Package manager note: `pnpm` is not installed in the local environment; npm workspaces (`npm`) are used.
