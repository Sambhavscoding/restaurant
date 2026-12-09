# Feature: RO-12 — Implement restaurant-scoped multilingual AI ordering adapter

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-12), `restaurant-ordering-architecture-updated` (§8), `apps/api/src/modules/menu/menu.service.ts`, `apps/api/src/modules/menu/menu-search.ts`, and `apps/api/src/modules/carts/carts.service.ts` (`createProposal` / `applyProposal`).

All requirements are settled upstream by RO-12, Architecture §8, and existing menu/proposal seams; no open clarifying questions block implementation.

## Feature Description

Implement a restaurant-scoped multilingual AI ordering adapter (Hindi, Hinglish, Bengali, English) that retrieves only relevant current menu records, validates all model-proposed item IDs against live availability and verified allergen tags, proposes cart changes via `CartsService.createProposal` (requiring explicit guest confirmation), and runs against a provider-independent `DummyBenchmarkAiAdapter` with zero external provider calls:
- **Provider-Independent Adapter (`apps/api/src/modules/ai-ordering/ai-adapter.ts`):**
  - `AiOrderingModelAdapter` interface taking `{ restaurantName, language, userMessage, retrievedMenuItems }` (never phone, consent, payment, or audit data) and returning `{ intent, reply, candidates, allergyMentioned, uncertain }`.
  - `DummyBenchmarkAiAdapter`: Deterministic multilingual adapter supporting `en`, `hi`, `bn`, and `hinglish` queries, add-to-cart requests, dietary/allergen queries, allergy-mention detection, and out-of-scope / prompt-injection refusal.
- **Validation & Proposal Boundary (`apps/api/src/modules/ai-ordering/ai-ordering.service.ts`):**
  - Retrieves only relevant public menu items for `restaurantId` via `MenuService.getPublicMenu` + `searchAvailableMenuItems` (capped to top 12 items).
  - Validates every candidate `menuItemId` against live restaurant items (`isAvailable` & verified allergen tags). Rejects unknown/unavailable/foreign items, never promises allergen safety, and never writes directly to `shared_carts`.
  - Calls `CartsService.createProposal` to produce a single-use `CartProposalDto` that the guest must explicitly confirm via `POST /api/cart/apply-proposal`.
  - Falls back gracefully to tap-to-order (`/table/menu`) on timeout, model error, or uncertainty. Logs only safe operational metadata (`intent`, `language`, `latencyMs`, `fallbackUsed`, `candidateCount`) — never allergy text or PII.
- **Frontend Chat UI (`/table/chat` & link on `/table/menu`):**
  - `AiChatPanel.tsx`: Multilingual selector (`en`, `hi`, `bn`, `hinglish`), chat thread, proposed cart summary with `Confirm & Apply to Cart` button, and tap-to-order fallback link.

## User Story

As a diner
I want to ask about the menu and propose cart additions in English, Hindi, Hinglish, or Bengali
So that I can order naturally while still confirming every cart change and relying on verified kitchen data.

## Problem Statement

`CartsService.createProposal` and `MenuService.searchPublicMenu` exist, but there is no `ai-ordering` module, no provider-independent adapter boundary, no multilingual benchmark fixture suite, and no `/table/chat` UI.

## Solution Statement

Create `apps/api/src/modules/ai-ordering/` (`ai-adapter.ts`, `ai-ordering.service.ts`, `ai-ordering.routes.ts`, `benchmark-fixtures.ts`, `ai-ordering.test.ts`), mount `POST /api/ai/chat` in `app.ts`, and add `AiChatPanel.tsx` + `/table/chat` page linked from `TapMenuPanel.tsx`.

## Out of Scope / Non-Goals

- Not included: Calling any external LLM provider API (deferred until post-pitch provider selection & terms verification).
- Not included: Direct cart/order/payment writes by the model.

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: Medium
**Primary Systems Affected**: `packages/shared/src/index.ts`, `apps/api/src/modules/ai-ordering/**`, `apps/api/src/app.ts`, `apps/web/src/app/table/chat/page.tsx`, `apps/web/src/features/ai-chat/AiChatPanel.tsx`, `apps/web/src/features/ordering/TapMenuPanel.tsx`
**Dependencies**: `MenuService`, `searchAvailableMenuItems`, `CartsService.createProposal`

## Related Work

**Implements**: RO-12 (`restaurant-qr-ordering.md` lines 176–189)
**Back-references**:
- `.claude/plans/ro-04-restaurant-setup-menu-admin.md` - Why: `MenuService` & `searchAvailableMenuItems`
- `.claude/plans/ro-06-tap-menu-shared-cart.md` - Why: `CartsService.createProposal` & `applyProposal`

---

## STEP-BY-STEP TASKS

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS.AI_CHAT: "/api/ai/chat"`.
  - Add `AiChatRequest` (`message`, `language`, `baseCartVersion`) and `AiChatResponse` (`intent`, `language`, `reply`, `proposal: CartProposalDto | null`, `allergyNotice: string | null`, `fallbackToTapMenu: boolean`).
- **VALIDATE**: `npm run build --workspace=@restaurant/shared; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/shared }`

### CREATE apps/api/src/modules/ai-ordering/ai-adapter.ts, ai-ordering.service.ts, ai-ordering.routes.ts, & UPDATE app.ts

- **IMPLEMENT**:
  - `AiOrderingModelAdapter` + `DummyBenchmarkAiAdapter` (supporting `en`, `hi`, `bn`, `hinglish`, prompt-injection/out-of-scope refusal, allergy mention detection, and timeout/uncertainty simulation).
  - `AiOrderingService`: retrieves top relevant restaurant menu items (no PII/phone/payment/audit), enforces timeout & candidate validation, creates `CartProposalDto` via `CartsService.createProposal`, and records safe operational metadata only.
  - `createAiOrderingRouter`: `POST /api/ai/chat` (`guestAuth`) mounted in `app.ts`.
- **VALIDATE**: `npm run build --workspace=@restaurant/api; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/api }`

### CREATE apps/web/src/features/ai-chat/AiChatPanel.tsx, app/table/chat/page.tsx, & UPDATE TapMenuPanel.tsx

- **IMPLEMENT**:
  - `/table/chat` page + `AiChatPanel` with language selector, chat messages, `Confirm & Apply to Cart` button calling `POST /api/cart/apply-proposal`, and link back to `/table/menu`.
  - Add link to `/table/chat` in `TapMenuPanel.tsx`.
- **VALIDATE**: `npm run build --workspace=@restaurant/web; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/web }`

### CREATE apps/api/src/modules/ai-ordering/benchmark-fixtures.ts & ai-ordering.test.ts

- **IMPLEMENT**:
  - Multilingual benchmark fixtures (`en`, `hi`, `bn`, `hinglish`), out-of-scope/prompt-injection test, invalid/foreign item rejection, allergy-safety non-claim + waiter notice, and model timeout fallback test.
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
