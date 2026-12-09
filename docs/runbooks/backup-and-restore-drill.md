# Backup Export & Restore Drill Runbook

## 1. Automated Encrypted Exports
- **Cadence:** Daily and weekly automated jobs via `EncryptedExportJob`.
- **Encryption & Transport:** Payloads are encrypted with AES-256-GCM before upload and transferred exclusively over TLS to private storage.
- **Retention:** 30 days.
- **Data Exclusion:** Active `allergy_declarations` and flagged allergy chat messages are strictly excluded from exports.
- **Failure Alerting:** Every export run writes `export.succeeded` or `export.failed` to `audit_events` and triggers `onAlert` on failure.

## 2. Isolated Restore Drills (Monthly & Pre-Pilot)
1. Restore the latest encrypted snapshot into an **isolated** staging database (never overwrite live production).
2. Reapply any post-backup deletion suppressions (`marketing_consents` withdrawals and terminal-order `allergy_declarations` deletions).
3. Enter **Recovery Mode** (`POST /api/admin/recovery/start`) before opening traffic.
4. Reconcile every open order (`needs_check` → `not_started` with fresh allergy check, `preparing`, `ready`, or `served`) and every active table (`paymentsReconciled`, `codesReconciled`).
5. End Recovery Mode (`POST /api/admin/recovery/end`) as admin and verify audit trail (`recovery.started`, `recovery.ended`).
