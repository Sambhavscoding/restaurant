# Restaurant QR Ordering & Loyalty System

Single-outlet dine-in ordering system built as a Next.js/TypeScript frontend (`apps/web`) and a modular TypeScript API (`apps/api`) sharing contracts via `packages/shared`.

## Workspace Layout

- `apps/web` — Next.js App Router frontend.
- `apps/api` — Modular TypeScript Express API.
- `packages/shared` — Shared TypeScript types, API path constants, and configuration constants.
- `render.yaml` — Render Web Service blueprint for `apps/api` with `/health` check.

## Local Development

1. Copy environment variables from `.env.example` into `apps/api/.env` and `apps/web/.env.local` (never commit `.env` files).
2. Install dependencies from the repository root:
   ```bash
   npm install
   ```
3. Start both frontend (`http://localhost:3000`) and API (`http://localhost:4000`):
   ```bash
   npm run dev
   ```
   Or start them individually:
   ```bash
   npm run dev:api
   npm run dev:web
   ```

## Verification Commands

- Typecheck all workspaces: `npm run typecheck`
- Build all workspaces: `npm run build`
- Run unit tests: `npm test`
- Run PostgreSQL integration tests (requires `docker compose up -d` and `TEST_DATABASE_URL`): `npm run test:integration`

## Deployment Shape

- **Vercel (`apps/web`):** Set `API_REWRITE_TARGET` to your backend URL. `apps/web/next.config.ts` rewrites `/api/:path*` to `${API_REWRITE_TARGET}/api/:path*` so staff session cookies remain same-origin.
- **Render (`apps/api`):** Uses `render.yaml`. `/health` and `/api/health` return service status without querying the database.
