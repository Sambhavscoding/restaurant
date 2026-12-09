# Implementation Report — RO-12: Restaurant-Scoped Multilingual AI Ordering Adapter

**Plan**: `.claude/plans/ro-12-multilingual-ai-ordering.md`   **Branch**: `N/A (not a git repository)`   **Status**: COMPLETE

## Summary
Implemented the restaurant-scoped multilingual AI ordering adapter (`DummyBenchmarkAiAdapter` supporting `en`, `hi`, `bn`, and `hinglish`), `AiOrderingService` (retrieving only relevant current menu records, validating candidate item IDs against live restaurant items, proposing cart changes via `CartsService.createProposal`, falling back to tap-to-order on timeout/uncertainty, and emitting safe operational metadata only), `POST /api/ai/chat`, and the `/table/chat` UI (`AiChatPanel.tsx`) linked from `/table/menu`.

## Tasks completed
- Update shared AI chat contracts → `packages/shared/src/index.ts` (UPDATE)
- Create AI ordering module & mount in `app.ts` → `apps/api/src/modules/ai-ordering/ai-adapter.ts`, `apps/api/src/modules/ai-ordering/ai-ordering.service.ts`, `apps/api/src/modules/ai-ordering/ai-ordering.routes.ts`, `apps/api/src/app.ts` (CREATE/UPDATE)
- Create `/table/chat` UI & link from menu → `apps/web/src/features/ai-chat/AiChatPanel.tsx`, `apps/web/src/app/table/chat/page.tsx`, `apps/web/src/features/ordering/TapMenuPanel.tsx` (CREATE/UPDATE)
- Add benchmark fixtures & tests → `apps/api/src/modules/ai-ordering/benchmark-fixtures.ts`, `apps/api/src/modules/ai-ordering/ai-ordering.test.ts` (CREATE)

## Tests added
- `apps/api/src/modules/ai-ordering/ai-ordering.test.ts` & `benchmark-fixtures.ts`: Covers English, Hinglish, Hindi, and Bengali order proposals, allergy-question non-claim + waiter notice, prompt-injection/out-of-scope refusal, unknown-dish fallback, foreign/invented item rejection, adapter error fallback, and PII/allergy-free operational metadata.

## Validation results
- `npm run build` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run typecheck` (`@restaurant/shared`, `@restaurant/api`, `@restaurant/web`): PASS
- `npm run test`:
  - `@restaurant/shared`: 2/2 PASS
  - `@restaurant/api`: 38/38 non-skipped PASS (1 skipped: `live Supabase RLS check` when `SUPABASE_DB_URL` is unset in test run)
  - `@restaurant/web`: 3/3 PASS

## Deviations from the plan
- None.

## Issues encountered
- `npm run test` ran with `BypassSandbox: true` because HTTP/WebSocket tests bind ephemeral `127.0.0.1` ports blocked by the Windows sandbox.
