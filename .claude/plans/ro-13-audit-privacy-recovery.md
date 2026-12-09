# Feature: RO-13 — Add audit, privacy controls, backups, and Recovery mode

The following plan is complete and grounded in `restaurant-qr-ordering.md` (RO-13), `restaurant-ordering-architecture-updated` (§§9–10), `supabase/migrations/0002_core_domain_tables.sql` (`audit_events`, `marketing_consents`), `apps/api/src/modules/carts/carts.service.ts`, and `apps/api/src/modules/orders/orders.service.ts`.

All requirements are settled upstream by RO-13, Architecture §§9–10, and the existing `audit_events` append-only schema; no open clarifying questions block implementation.

## Feature Description

Implement audit inspection & log redaction, privacy/consent suppression & retention notice, AES-256-GCM encrypted backup export job (excluding allergy declarations), restore-drill runbook, and full Recovery mode with order/table reconciliation gates:
- **Audit & Privacy Controls (`apps/api/src/modules/audit/`):**
  - `redactSensitiveForLog(obj)`: Strips secrets, OTPs, session tokens, payment payloads, and allergy details before logging.
  - `AuditService`: Admin audit log query (`GET /api/admin/audit-events`), marketing consent withdrawal (`POST /api/privacy/consent/withdraw` keeping only keyed `phone_hash`, `restaurant_id`, `withdrawn_at`, `source`), and privacy retention notice (`GET /api/privacy/notice`, explicitly not promising provider-side allergy deletion until Supabase/AI terms are verified).
- **Encrypted Backup Export Job & Runbook (`apps/api/src/jobs/exports/backup-export.job.ts`, `docs/runbooks/backup-and-restore-drill.md`):**
  - `EncryptedExportJob`: Exports tenant records while **strictly excluding** `allergy_declarations` and flagged allergy chat; encrypts with AES-256-GCM; writes `export.succeeded` / `export.failed` to `audit_events`; invokes alert callback on failure.
  - Runbook documenting daily/weekly TLS-encrypted exports, 30-day retention, failure alerts, and monthly + pre-pilot isolated restore drills.
- **Recovery Mode (`supabase/migrations/0011_recovery_mode.sql`, `apps/api/src/modules/recovery/`, `/admin/recovery`):**
  - `recovery_states`, `recovery_order_checks`, and `recovery_table_checks` tables with `FORCE ROW LEVEL SECURITY`.
  - Entering Recovery mode (`POST /api/admin/recovery/start`, `admin` only) pauses new online orders (`CartsService.submitCart` -> `503 RECOVERY_MODE_ACTIVE`) and automatic kitchen sends (`OrdersService.acceptOrder` -> `503 RECOVERY_MODE_ACTIVE`), and marks all non-terminal orders as `needs_check`.
  - Staff reconcile each order (`not_started` with fresh allergy check, `preparing`, `ready`, `served`, or `unclear` held) without resending `preparing`/`ready`/`served`, and reconcile each occupied table's payments, cash, loyalty, and table codes.
  - Only `admin` may end Recovery mode (`POST /api/admin/recovery/end`), and only after every active table and open order is checked; records actor and timestamp in `audit_events`.

## User Story

As a restaurant admin or staff member
I want tamper-evident audit logs, encrypted allergy-free backups, and a guided Recovery mode after any database restore or outage
So that sensitive data stays protected and staff never duplicate cooking or payments during recovery.

## Problem Statement

`audit_events` is append-only in `0002_core_domain_tables.sql`, but there is no audit query API, no log-redaction helper, no consent-withdrawal/privacy-notice endpoint, no encrypted export job excluding allergy data, no restore-drill runbook, and no Recovery mode state machine gating online orders and kitchen sends.

## Solution Statement

Add `0011_recovery_mode.sql`, create `apps/api/src/modules/audit/` (`AuditService`, `createAuditRouter`), `apps/api/src/jobs/exports/backup-export.job.ts`, `apps/api/src/modules/recovery/` (`RecoveryService`, `createRecoveryRouter`), gate `CartsService.submitCart` and `OrdersService.acceptOrder` on `recovery_states`, add `docs/runbooks/backup-and-restore-drill.md`, and build `/admin/recovery` (`RecoveryModePanel.tsx`).

## Out of Scope / Non-Goals

- Not included: Automated cloud S3/GCS upload credentials (prototype uses local/in-memory encrypted export buffer + TLS upload interface).
- Not included: Real customer allergy data in prototype fixtures.

## Feature Metadata

**Feature Type**: New Capability
**Estimated Complexity**: High
**Primary Systems Affected**: `supabase/migrations/0011_recovery_mode.sql`, `packages/shared/src/index.ts`, `apps/api/src/modules/audit/**`, `apps/api/src/modules/recovery/**`, `apps/api/src/jobs/exports/backup-export.job.ts`, `apps/api/src/modules/carts/carts.service.ts`, `apps/api/src/modules/orders/orders.service.ts`, `apps/api/src/app.ts`, `apps/web/src/app/admin/recovery/page.tsx`, `docs/runbooks/backup-and-restore-drill.md`
**Dependencies**: Node `crypto` (AES-256-GCM), `audit_events`, `marketing_consents`

## Related Work

**Implements**: RO-13 (`restaurant-qr-ordering.md` lines 190–206)

---

## STEP-BY-STEP TASKS

### CREATE supabase/migrations/0011_recovery_mode.sql

- **IMPLEMENT**:
  - `recovery_states` (`restaurant_id UNIQUE`, `is_active`, `started_by`, `started_at`, `ended_by`, `ended_at`, `notes`) with `FORCE ROW LEVEL SECURITY` + `tenant_isolation`.
  - `recovery_order_checks` (`restaurant_id`, `order_id UNIQUE`, `recorded_state`, `fresh_allergy_checked`, `checked_by`, `checked_at`) with `FORCE ROW LEVEL SECURITY` + `tenant_isolation`.
  - `recovery_table_checks` (`restaurant_id`, `table_id UNIQUE`, `payments_reconciled`, `codes_reconciled`, `checked_by`, `checked_at`) with `FORCE ROW LEVEL SECURITY` + `tenant_isolation`.
- **VALIDATE**: `npm run db:migrate --workspace=@restaurant/api`

### UPDATE packages/shared/src/index.ts

- **IMPLEMENT**:
  - Add `API_PATHS`: `ADMIN_AUDIT_EVENTS: "/api/admin/audit-events"`, `PRIVACY_NOTICE: "/api/privacy/notice"`, `PRIVACY_CONSENT_WITHDRAW: "/api/privacy/consent/withdraw"`, `ADMIN_RECOVERY: "/api/admin/recovery"`, `ADMIN_RECOVERY_START: "/api/admin/recovery/start"`, `ADMIN_RECOVERY_END: "/api/admin/recovery/end"`.
  - Add `AuditEventDto`, `PrivacyNoticeDto`, `RecoveryOrderState`, `RecoveryStatusDto`, and `"recovery.changed"` to `RealtimeEventType`.
- **VALIDATE**: `npm run build --workspace=@restaurant/shared; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/shared }`

### CREATE audit, encrypted export job, & recovery backend + gate carts/orders

- **IMPLEMENT**:
  - `apps/api/src/modules/audit/audit.service.ts` & `audit.routes.ts` (`redactSensitiveForLog`, `listAuditEvents`, `withdrawMarketingConsent`, `getPrivacyNotice`).
  - `apps/api/src/jobs/exports/backup-export.job.ts` (AES-256-GCM encrypted export excluding `allergy_declarations`, auditing success/failure, alerting on failure).
  - `apps/api/src/modules/recovery/recovery.service.ts` & `recovery.routes.ts` (`getStatus`, `startRecovery`, `checkOrder`, `checkTable`, `endRecovery`).
  - Gate `CartsService.submitCart` and `OrdersService.acceptOrder` on active `recovery_states` (`503 RECOVERY_MODE_ACTIVE`), and wire routers + `recovery.changed` in `app.ts` and `realtime-hub.ts`.
  - Create `docs/runbooks/backup-and-restore-drill.md`.
- **VALIDATE**: `npm run build --workspace=@restaurant/api; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/api }`

### CREATE apps/web/src/app/admin/recovery/page.tsx & RecoveryModePanel.tsx

- **IMPLEMENT**:
  - `/admin/recovery` page + `RecoveryModePanel.tsx` for starting/ending Recovery mode, checking open orders (`not_started` + fresh allergy check / `preparing` / `ready` / `served` / `unclear`), reconciling tables, and viewing audit events.
- **VALIDATE**: `npm run build --workspace=@restaurant/web; if ($LASTEXITCODE -eq 0) { npm run typecheck --workspace=@restaurant/web }`

### CREATE apps/api/src/modules/recovery/recovery.test.ts

- **IMPLEMENT**:
  - Test `redactSensitiveForLog` strips secrets, OTPs, tokens, payment payloads, and allergy text.
  - Test `EncryptedExportJob` encrypts output, excludes `allergy_declarations`, and audits success/failure.
  - Test Recovery mode lifecycle: blocks `submitCart` & `acceptOrder` (`503`), requires fresh allergy check for `not_started`, never resends `preparing`/`ready`/`served`, blocks `endRecovery` until all tables & orders are checked, and enforces `admin`-only `start`/`end`.
- **VALIDATE**: `npm run build; if ($LASTEXITCODE -eq 0) { npm run typecheck }; if ($LASTEXITCODE -eq 0) { npm run test }`
