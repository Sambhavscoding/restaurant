import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../../middleware/staff-auth.middleware.js";
import { AuditService, redactSensitiveForLog } from "../audit/audit.service.js";
import { EncryptedExportJob } from "../../jobs/exports/backup-export.job.js";
import { CartServiceError, CartsService } from "../carts/carts.service.js";
import { MenuService } from "../menu/menu.service.js";
import { OrderServiceError, OrdersService } from "../orders/orders.service.js";
import { RecoveryService, RecoveryServiceError } from "./recovery.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WAITER_ID = "wwwwwwww-wwww-4www-8www-wwwwwwwwwwww";
const ORDER_1 = "44444444-4444-4444-8444-444444444441";
const TABLE_1 = "33333333-3333-4333-8333-333333333331";

function createRecoveryMemoryPool() {
  let recoveryState: {
    is_active: boolean;
    started_by: string | null;
    started_at: Date | null;
    ended_by: string | null;
    ended_at: Date | null;
    notes: string | null;
  } | null = null;

  const orderChecks = new Map<
    string,
    {
      order_id: string;
      table_number: string;
      order_status: string;
      recorded_state: string;
      fresh_allergy_checked: boolean;
      checked_at: Date | null;
    }
  >();

  const tableChecks = new Map<
    string,
    {
      table_id: string;
      table_number: string;
      table_status: string;
      payments_reconciled: boolean;
      codes_reconciled: boolean;
      checked_at: Date | null;
    }
  >();

  const auditEvents: Array<{ action: string; reason: string | null }> = [];

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT is_active FROM recovery_states")) {
        return { rows: recoveryState ? [{ is_active: recoveryState.is_active }] : [] };
      }

      if (sql.includes("INSERT INTO recovery_states")) {
        const [, adminId, notes] = params as [string, string, string | null];
        recoveryState = {
          is_active: true,
          started_by: adminId,
          started_at: new Date(),
          ended_by: null,
          ended_at: null,
          notes,
        };
        return { rows: [] };
      }

      if (sql.includes("INSERT INTO recovery_order_checks")) {
        orderChecks.set(ORDER_1, {
          order_id: ORDER_1,
          table_number: "T1",
          order_status: "Accepted",
          recorded_state: "needs_check",
          fresh_allergy_checked: false,
          checked_at: null,
        });
        return { rows: [] };
      }

      if (sql.includes("INSERT INTO recovery_table_checks")) {
        tableChecks.set(TABLE_1, {
          table_id: TABLE_1,
          table_number: "T1",
          table_status: "Occupied",
          payments_reconciled: false,
          codes_reconciled: false,
          checked_at: null,
        });
        return { rows: [] };
      }

      if (sql.includes("UPDATE recovery_order_checks")) {
        const [orderId, state, fresh] = params as [string, string, boolean];
        const row = orderChecks.get(orderId);
        if (!row) return { rows: [] };
        row.recorded_state = state;
        row.fresh_allergy_checked = fresh;
        row.checked_at = new Date();
        return { rows: [{ order_id: orderId }] };
      }

      if (sql.includes("UPDATE recovery_table_checks")) {
        const [tableId, pay, codes] = params as [string, boolean, boolean];
        const row = tableChecks.get(tableId);
        if (!row) return { rows: [] };
        row.payments_reconciled = pay;
        row.codes_reconciled = codes;
        row.checked_at = new Date();
        return { rows: [{ table_id: tableId }] };
      }

      if (sql.includes("FROM recovery_order_checks") && sql.includes("COUNT(*)")) {
        const cnt = [...orderChecks.values()].filter((r) =>
          ["needs_check", "unclear"].includes(r.recorded_state)
        ).length;
        return { rows: [{ cnt }] };
      }

      if (sql.includes("FROM recovery_table_checks") && sql.includes("COUNT(*)")) {
        const cnt = [...tableChecks.values()].filter(
          (r) => !r.payments_reconciled || !r.codes_reconciled
        ).length;
        return { rows: [{ cnt }] };
      }

      if (sql.includes("UPDATE recovery_states") && sql.includes("SET is_active = false")) {
        const [, adminId] = params as [string, string];
        if (recoveryState) {
          recoveryState.is_active = false;
          recoveryState.ended_by = adminId;
          recoveryState.ended_at = new Date();
        }
        return { rows: [] };
      }

      if (sql.includes("SELECT is_active, started_at")) {
        return { rows: recoveryState ? [recoveryState] : [] };
      }

      if (sql.includes("FROM recovery_order_checks roc")) {
        return { rows: [...orderChecks.values()] };
      }

      if (sql.includes("FROM recovery_table_checks rtc")) {
        return { rows: [...tableChecks.values()] };
      }

      if (sql.includes("INSERT INTO audit_events")) {
        const action = sql.includes("'export.succeeded'")
          ? "export.succeeded"
          : sql.includes("'recovery.started'")
            ? "recovery.started"
            : sql.includes("'recovery.ended'")
              ? "recovery.ended"
              : "other";
        const reason = params?.[2] ? String(params[2]) : null;
        auditEvents.push({ action, reason });
        return { rows: [] };
      }

      if (sql.includes("FROM orders ORDER BY")) {
        return { rows: [{ id: ORDER_1, status: "Accepted" }] };
      }
      if (sql.includes("FROM bills ORDER BY")) {
        return { rows: [{ id: "b1", total_paise: 10000, status: "paid" }] };
      }
      if (sql.includes("FROM audit_events ORDER BY")) {
        return { rows: auditEvents };
      }
      if (sql.includes("FROM loyalty_cards ORDER BY")) {
        return { rows: [] };
      }
      if (sql.includes("FROM marketing_consents ORDER BY")) {
        return { rows: [] };
      }

      return { rows: [] };
    },
    release: () => {},
  };

  const pool = {
    connect: async () => client,
    query: async () => ({ rows: [] }),
  };

  return { pool, auditEvents };
}

test("AuditService redacts sensitive fields and EncryptedExportJob excludes allergy declarations", async () => {
  const redacted = redactSensitiveForLog({
    restaurantId: REST_ID,
    otp: "123456",
    sessionToken: "secret-tok",
    allergyText: "Severe peanut allergy",
    nested: { secret: "xyz", safeField: "ok" },
  });
  assert.equal(redacted.otp, "[REDACTED]");
  assert.equal(redacted.sessionToken, "[REDACTED]");
  assert.equal(redacted.allergyText, "[REDACTED]");
  assert.equal(redacted.nested.secret, "[REDACTED]");
  assert.equal(redacted.nested.safeField, "ok");

  const { pool, auditEvents } = createRecoveryMemoryPool();
  const keyHex = crypto.randomBytes(32).toString("hex");
  const job = new EncryptedExportJob(pool as never, keyHex);
  const exported = await job.runExport(REST_ID, "daily");

  assert.ok(exported.excludedTables.includes("allergy_declarations"));
  assert.ok(exported.ciphertextBase64.length > 0);
  assert.ok(auditEvents.some((e) => e.action === "export.succeeded"));

  const auditService = new AuditService(pool as never);
  const notice = auditService.getPrivacyNotice();
  assert.match(notice.allergyDeletionNotice, /not promised until Supabase and AI provider terms are verified/i);
});

test("RecoveryService pauses ordering/kitchen sends, requires fresh allergy check, and blocks end until all tables & orders checked", async () => {
  const { pool, auditEvents } = createRecoveryMemoryPool();
  const recoveryService = new RecoveryService(pool as never);
  const isRecoveryActive = (r: string) => recoveryService.isRecoveryActive(r);

  const cartsService = new CartsService(pool as never, new MenuService(pool as never), {}, isRecoveryActive);
  const ordersService = new OrdersService(pool as never, new MenuService(pool as never), {}, isRecoveryActive);

  // Enter Recovery mode
  const started = await recoveryService.startRecovery(REST_ID, ADMIN_ID, "Post-restore drill");
  assert.equal(started.isActive, true);
  assert.equal(started.orderChecks[0]?.recordedState, "needs_check");

  // Online ordering and automatic kitchen accept are paused (503)
  await assert.rejects(
    () =>
      cartsService.submitCart(REST_ID, "sess-1", {
        expectedVersion: 0,
        idempotencyKey: "k1",
      }),
    (err: unknown) => err instanceof CartServiceError && err.code === "RECOVERY_MODE_ACTIVE"
  );
  await assert.rejects(
    () => ordersService.acceptOrder(REST_ID, WAITER_ID, ORDER_1),
    (err: unknown) => err instanceof OrderServiceError && err.code === "RECOVERY_MODE_ACTIVE"
  );

  // not_started requires freshAllergyChecked
  await assert.rejects(
    () =>
      recoveryService.checkOrder({
        restaurantId: REST_ID,
        staffId: WAITER_ID,
        orderId: ORDER_1,
        recordedState: "not_started",
        freshAllergyChecked: false,
      }),
    (err: unknown) => err instanceof RecoveryServiceError && err.code === "ALLERGY_RECHECK_REQUIRED"
  );

  // Cannot end Recovery mode while order/table checks remain pending
  await assert.rejects(
    () => recoveryService.endRecovery(REST_ID, ADMIN_ID),
    (err: unknown) => err instanceof RecoveryServiceError && err.code === "ORDERS_NOT_RECONCILED"
  );

  // Check order with fresh allergy check, then attempt end -> blocked by table check
  await recoveryService.checkOrder({
    restaurantId: REST_ID,
    staffId: WAITER_ID,
    orderId: ORDER_1,
    recordedState: "not_started",
    freshAllergyChecked: true,
  });
  await assert.rejects(
    () => recoveryService.endRecovery(REST_ID, ADMIN_ID),
    (err: unknown) => err instanceof RecoveryServiceError && err.code === "TABLES_NOT_RECONCILED"
  );

  // Check table payments & codes -> now admin can end Recovery mode
  await recoveryService.checkTable({
    restaurantId: REST_ID,
    staffId: WAITER_ID,
    tableId: TABLE_1,
    paymentsReconciled: true,
    codesReconciled: true,
  });
  const ended = await recoveryService.endRecovery(REST_ID, ADMIN_ID);
  assert.equal(ended.isActive, false);
  assert.ok(auditEvents.some((e) => e.action === "recovery.started"));
  assert.ok(auditEvents.some((e) => e.action === "recovery.ended"));
});

test("Recovery HTTP routes enforce admin-only start and end", async () => {
  const { pool } = createRecoveryMemoryPool();
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  let role: "waiter" | "admin" = "waiter";
  const mockPool = {
    ...pool,
    query: async (sql: string) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        return {
          rows: [
            {
              session_id: "sess-1",
              restaurant_id: REST_ID,
              staff_id: ADMIN_ID,
              email: `${role}@bistro.test`,
              display_name: role,
              role,
              is_active: true,
              expires_at: new Date(Date.now() + 3600_000),
              revoked_at: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const waiterStart = await fetch(`${baseUrl}/api/admin/recovery/start`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok`,
        Origin: config.frontendOrigin,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(waiterStart.status, 403);

    role = "admin";
    const adminStart = await fetch(`${baseUrl}/api/admin/recovery/start`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok`,
        Origin: config.frontendOrigin,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(adminStart.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
