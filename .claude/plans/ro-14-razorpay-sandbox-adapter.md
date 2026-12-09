# Feature: RO-14 — Integrate approved payment gateway flow (approval-gated)

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-14), `restaurant-ordering-architecture-updated` (§6), `apps/api/src/modules/payments/payment-gateway.adapter.ts`, `apps/api/src/modules/payments/payments.service.ts`, and `apps/api/src/config/env.ts`.

All requirements are settled upstream by RO-14, Architecture §6, and the RO-10 `PaymentGatewayAdapter` seam; live credentials remain gated on owner approval of Razorpay Checkout vs. dynamic UPI QR.

## Feature Description

Implement the approval-gated `RazorpaySandboxAdapter` behind the existing `PaymentGatewayAdapter` interface so the backend can execute sandboxed Razorpay Checkout or dynamic UPI QR flows (never static restaurant UPI QR) using test-mode credentials only:
- **Razorpay Sandbox Adapter (`apps/api/src/modules/payments/providers/razorpay/razorpay.adapter.ts`):**
  - Implements `PaymentGatewayAdapter` (`createAttempt`, `checkAttemptStatus`, `verifyWebhookSignature`).
  - Explicitly rejects live keys (`rzp_live_*`) while `PAYMENT_MODE === "test_only"` (prototype mode).
  - Supports `"checkout"` or `"dynamic_upi_qr"` flow (configured via `RAZORPAY_FLOW_MODE`, defaulting to `"checkout"`).
  - Verifies `X-Razorpay-Signature` HMAC-SHA256 against the raw request body using `crypto.timingSafeEqual`.
  - Never exposes `RAZORPAY_KEY_SECRET` or `RAZORPAY_WEBHOOK_SECRET` in responses, frontend env, or logs.
- **Config & Wiring (`apps/api/src/config/env.ts`, `apps/api/src/app.ts`, `payments.routes.ts`):**
  - Add optional `razorpayKeyId`, `razorpayKeySecret`, `razorpayWebhookSecret`, `razorpayFlowMode` to `ApiConfig` (throwing if `rzp_live_` is passed).
  - Accept `x-razorpay-signature` header in `POST /api/payments/webhook` alongside `x-payment-signature`.
  - Use `RazorpaySandboxAdapter` in `app.ts` when sandbox keys are configured; otherwise fall back to `TestPaymentSimulatorAdapter`.

## User Story

As a restaurant owner
I want a sandboxed Razorpay adapter ready behind the payment gateway interface
So that once Checkout vs. dynamic UPI QR is approved, we can switch from the simulator to Razorpay test mode without changing billing or webhook invariants.

## Problem Statement

RO-10 established `PaymentGatewayAdapter` and `TestPaymentSimulatorAdapter`, but there is no Razorpay sandbox implementation for `createAttempt`, `checkAttemptStatus`, or `X-Razorpay-Signature` verification.

## Solution Statement

Create `apps/api/src/modules/payments/providers/razorpay/razorpay.adapter.ts`, add sandbox-guarded Razorpay config fields in `env.ts`, accept `x-razorpay-signature` in `payments.routes.ts`, wire in `app.ts`, and add unit/integration tests covering signature verification, live-key rejection, and reconciliation.

## Out of Scope / Non-Goals

- Not included: Live production Razorpay keys (`rzp_live_*`) or real money charges.
- Not included: Static restaurant-owned UPI QR codes.

## Feature Metadata

**Feature Type**: New Capability (Approval-Gated Sandbox)
**Estimated Complexity**: Medium
**Primary Systems Affected**: `apps/api/src/config/env.ts`, `apps/api/src/modules/payments/providers/razorpay/razorpay.adapter.ts`, `apps/api/src/modules/payments/payments.routes.ts`, `apps/api/src/app.ts`
**Dependencies**: `PaymentGatewayAdapter`, `PaymentsService` (RO-10)

## Related Work

**Implements**: RO-14 (`restaurant-qr-ordering.md` lines 207–218)
**Back-references**:
- `.claude/plans/ro-10-billing-payments-reports.md` - Why: provides `PaymentGatewayAdapter`, `PaymentsService`, and `payment_webhook_events`

---

## STEP-BY-STEP TASKS

### UPDATE apps/api/src/config/env.ts

- **IMPLEMENT**:
  - Add optional `razorpayKeyId`, `razorpayKeySecret`, `razorpayWebhookSecret`, `razorpayFlowMode: "checkout" | "dynamic_upi_qr"`.
  - Reject any `RAZORPAY_KEY_ID` starting with `rzp_live_` in prototype/test mode.
- **VALIDATE**: `npm run typecheck --workspace=@restaurant/api`

### CREATE apps/api/src/modules/payments/providers/razorpay/razorpay.adapter.ts & UPDATE payments.routes.ts & app.ts

- **IMPLEMENT**:
  - `RazorpaySandboxAdapter` implementing `PaymentGatewayAdapter` with `fetchImpl` injection for deterministic unit testing and real Razorpay sandbox API calls when configured.
  - Accept `x-razorpay-signature` or `x-payment-signature` in `payments.routes.ts`.
  - Select `RazorpaySandboxAdapter` in `app.ts` when `config.razorpayKeyId && config.razorpayKeySecret && config.razorpayWebhookSecret` are set.
- **VALIDATE**: `npm run build --workspace=@restaurant/api; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/api }`

### CREATE apps/api/src/modules/payments/providers/razorpay/razorpay.test.ts

- **IMPLEMENT**:
  - Test live-key rejection (`rzp_live_...` throws).
  - Test `createAttempt` & `checkAttemptStatus` against mocked Razorpay sandbox HTTP responses.
  - Test `X-Razorpay-Signature` HMAC-SHA256 verification (valid vs tampered raw body).
  - Test end-to-end `PaymentsService.handleWebhook` with `RazorpaySandboxAdapter`.
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
