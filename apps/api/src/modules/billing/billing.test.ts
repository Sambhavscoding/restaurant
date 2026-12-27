import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../../middleware/staff-auth.middleware.js";
import { GUEST_SESSION_COOKIE_NAME } from "../../middleware/guest-auth.middleware.js";
import { BillingService } from "./billing.service.js";
import {
  TEST_SIMULATOR_WEBHOOK_SECRET,
  TestPaymentSimulatorAdapter,
} from "../payments/payment-gateway.adapter.js";
import { PaymentsService, PaymentsServiceError } from "../payments/payments.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SESSION_1 = "22222222-2222-4222-8222-222222222221";
const SESSION_2 = "22222222-2222-4222-8222-222222222222";
const TABLE_1 = "33333333-3333-4333-8333-333333333331";
const TABLE_2 = "33333333-3333-4333-8333-333333333332";

interface BillMem {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  status: "open" | "paid";
  paid_method: "cash" | "upi" | "card" | null;
  paid_at: Date | null;
  bill_requested_at: Date | null;
  cash_collected_at: Date | null;
  cash_collected_by: string | null;
  created_at: Date;
  updated_at: Date;
}

interface AttemptMem {
  id: string;
  restaurant_id: string;
  bill_id: string;
  method: "cash" | "upi" | "card";
  amount_paise: number;
  status: "pending" | "succeeded" | "failed" | "expired";
  provider: string;
  provider_payment_id: string | null;
  idempotency_key: string;
  expires_at: Date | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

function createBillingMemoryPool() {
  const sessions = new Map<
    string,
    { id: string; table_id: string; table_number: string; status: string; gst_rate_bps: number; closed_at: Date | null }
  >([
    [SESSION_1, { id: SESSION_1, table_id: TABLE_1, table_number: "T1", status: "active", gst_rate_bps: 500, closed_at: null }],
    [SESSION_2, { id: SESSION_2, table_id: TABLE_2, table_number: "T2", status: "active", gst_rate_bps: 500, closed_at: null }],
  ]);

  const tables = new Map<string, { id: string; status: string }>([
    [TABLE_1, { id: TABLE_1, status: "Occupied" }],
    [TABLE_2, { id: TABLE_2, status: "Occupied" }],
  ]);

  const orders: Array<{ table_session_id: string; status: string; subtotal_paise: number }> = [
    { table_session_id: SESSION_1, status: "Accepted", subtotal_paise: 20000 },
    { table_session_id: SESSION_1, status: "Served", subtotal_paise: 10000 },
    { table_session_id: SESSION_1, status: "Cancelled", subtotal_paise: 50000 },
    { table_session_id: SESSION_2, status: "Accepted", subtotal_paise: 40000 },
  ];

  const bills = new Map<string, BillMem>();
  const attempts = new Map<string, AttemptMem>();
  const webhookEvents = new Set<string>();
  let currentTenant = REST_ID;
  let seq = 0;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("set_config('app.current_restaurant_id'")) {
        currentTenant = String(params?.[0] ?? "");
        return { rows: [] };
      }

      if (sql.includes("FROM table_sessions ts") && sql.includes("WHERE ts.id = $1")) {
        const sid = String(params?.[0] ?? "");
        const s = sessions.get(sid);
        return { rows: s ? [s] : [] };
      }

      if (sql.includes("FROM bills b") && sql.includes("WHERE b.table_session_id = $1")) {
        const sid = String(params?.[0] ?? "");
        const b = [...bills.values()].find((x) => x.table_session_id === sid);
        if (!b) return { rows: [] };
        const s = sessions.get(b.table_session_id);
        return {
          rows: [
            {
              ...b,
              table_id: s?.table_id,
              table_number: s?.table_number,
              gst_rate_bps: s?.gst_rate_bps ?? 500,
            },
          ],
        };
      }

      if (sql.includes("FROM bills b") && sql.includes("WHERE b.id = $1")) {
        const id = String(params?.[0] ?? "");
        const b = bills.get(id);
        if (!b) return { rows: [] };
        const s = sessions.get(b.table_session_id);
        return {
          rows: [
            {
              ...b,
              table_id: s?.table_id,
              table_number: s?.table_number,
              gst_rate_bps: s?.gst_rate_bps ?? 500,
            },
          ],
        };
      }

      if (sql.includes("SELECT * FROM bills WHERE table_session_id = $1")) {
        const sid = String(params?.[0] ?? "");
        const b = [...bills.values()].find((x) => x.table_session_id === sid);
        return { rows: b ? [b] : [] };
      }

      if (sql.includes("SELECT * FROM bills WHERE id = $1")) {
        const id = String(params?.[0] ?? "");
        const b = bills.get(id);
        return { rows: b ? [b] : [] };
      }

      if (sql.includes("COALESCE(SUM(oi.unit_price_paise * oi.quantity), 0)")) {
        const sid = String(params?.[0] ?? "");
        const sum = orders
          .filter(
            (o) =>
              o.table_session_id === sid &&
              ["Accepted", "Preparing", "Ready", "Served"].includes(o.status)
          )
          .reduce((acc, o) => acc + o.subtotal_paise, 0);
        return { rows: [{ subtotal_paise: sum }] };
      }

      if (sql.includes("INSERT INTO bills")) {
        const [restaurant_id, table_session_id, subtotal_paise, tax_paise, total_paise] = params as [
          string,
          string,
          number,
          number,
          number,
        ];
        const existing = [...bills.values()].find((x) => x.table_session_id === table_session_id);
        if (existing) {
          existing.subtotal_paise = subtotal_paise;
          existing.tax_paise = tax_paise;
          existing.total_paise = total_paise;
          existing.updated_at = new Date();
          return { rows: [existing] };
        }
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
        const row: BillMem = {
          id,
          restaurant_id,
          table_session_id,
          subtotal_paise,
          tax_paise,
          total_paise,
          status: "open",
          paid_method: null,
          paid_at: null,
          bill_requested_at: null,
          cash_collected_at: null,
          cash_collected_by: null,
          created_at: new Date(),
          updated_at: new Date(),
        };
        bills.set(id, row);
        return { rows: [row] };
      }

      if (sql.includes("FROM payment_attempts") && sql.includes("WHERE bill_id = ANY")) {
        const billIds = (params?.[0] as string[]) ?? [];
        return {
          rows: [...attempts.values()]
            .filter((a) => billIds.includes(a.bill_id))
            .sort((a, b) => b.created_at.getTime() - a.created_at.getTime()),
        };
      }

      if (sql.includes("SELECT * FROM payment_attempts WHERE bill_id = $1 AND idempotency_key = $2")) {
        const [billId, key] = params as [string, string];
        const a = [...attempts.values()].find((x) => x.bill_id === billId && x.idempotency_key === key);
        return { rows: a ? [a] : [] };
      }

      if (sql.includes("SELECT * FROM payment_attempts") && sql.includes("method = 'cash' AND status = 'pending'")) {
        const billId = String(params?.[0] ?? "");
        const a = [...attempts.values()].find(
          (x) => x.bill_id === billId && x.method === "cash" && x.status === "pending"
        );
        return { rows: a ? [a] : [] };
      }

      if (sql.includes("SELECT id, status FROM payment_attempts") || sql.includes("SELECT id FROM payment_attempts")) {
        const billId = String(params?.[0] ?? "");
        const excludeCash = sql.includes("method <> 'cash'");
        const a = [...attempts.values()].find((x) => {
          if (x.bill_id !== billId) return false;
          if (excludeCash) {
            return (
              (x.method !== "cash" && (x.status === "pending" || x.status === "succeeded")) ||
              (x.method === "cash" && x.status === "succeeded")
            );
          }
          return x.status === "pending" || x.status === "succeeded";
        });
        return { rows: a ? [{ id: a.id, status: a.status }] : [] };
      }

      if (sql.includes("INSERT INTO payment_attempts")) {
        const isCashSucceeded = sql.includes("'cash'") && sql.includes("'succeeded'");
        const isCashPending = sql.includes("'cash'") && sql.includes("'pending'");
        if (isCashSucceeded || isCashPending) {
          const [restaurant_id, bill_id, amount_paise, idempotency_key] = params as [
            string,
            string,
            number,
            string,
          ];
          const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
          const row: AttemptMem = {
            id,
            restaurant_id,
            bill_id,
            method: "cash",
            amount_paise,
            status: isCashPending ? "pending" : "succeeded",
            provider: "cash_register",
            provider_payment_id: null,
            idempotency_key,
            expires_at: null,
            failure_reason: null,
            created_at: new Date(),
            updated_at: new Date(),
          };
          attempts.set(id, row);
          return { rows: [row] };
        }
        const [restaurant_id, bill_id, method, amount_paise, provider, provider_payment_id, idempotency_key, expires_at] =
          params as [string, string, "upi" | "card", number, string, string, string, Date];
        const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
        const row: AttemptMem = {
          id,
          restaurant_id,
          bill_id,
          method,
          amount_paise,
          status: "pending",
          provider,
          provider_payment_id,
          idempotency_key,
          expires_at,
          failure_reason: null,
          created_at: new Date(),
          updated_at: new Date(),
        };
        attempts.set(id, row);
        return { rows: [row] };
      }

      if (sql.includes("INSERT INTO payment_webhook_events")) {
        const [, provider, eventId] = params as [string, string, string];
        const k = `${provider}:${eventId}`;
        if (webhookEvents.has(k)) return { rows: [] };
        webhookEvents.add(k);
        return { rows: [{ id: `wh-${++seq}` }] };
      }

      if (sql.includes("FROM payment_attempts pa") && sql.includes("JOIN bills b")) {
        const [attemptId, tableSessionId] = params as [string, string];
        const a = attempts.get(attemptId);
        if (!a || a.restaurant_id !== currentTenant) return { rows: [] };
        const b = bills.get(a.bill_id);
        if (!b || b.restaurant_id !== currentTenant || b.table_session_id !== tableSessionId) {
          return { rows: [] };
        }
        return { rows: [a] };
      }

      if (sql.includes("SELECT * FROM payment_attempts WHERE id = $1 FOR UPDATE")) {
        const id = String(params?.[0] ?? "");
        const a = attempts.get(id);
        if (!a || a.restaurant_id !== currentTenant) return { rows: [] };
        return { rows: [a] };
      }

      if (sql.includes("UPDATE payment_attempts") && sql.includes("status = 'succeeded'")) {
        const id = String(params?.[0] ?? "");
        const a = attempts.get(id)!;
        a.status = "succeeded";
        if (params && params[1]) {
          a.idempotency_key = String(params[1]);
        }
        a.updated_at = new Date();
        return { rows: [a] };
      }

      if (sql.includes("FROM service_requests") || sql.includes("INTO service_requests") || sql.includes("UPDATE service_requests")) {
        return { rows: [] };
      }

      if (sql.includes("UPDATE bills") && sql.includes("SET bill_requested_at =")) {
        const whereId = sql.includes("WHERE id = $1");
        const b = whereId
          ? bills.get(String(params?.[0] ?? ""))!
          : [...bills.values()].find((x) => x.table_session_id === String(params?.[0] ?? ""))!;
        if (!b.bill_requested_at) b.bill_requested_at = new Date();
        b.updated_at = new Date();
        return { rows: [b] };
      }

      if (sql.includes("UPDATE bills") && sql.includes("SET cash_collected_at =")) {
        const [billId, staffId] = params as [string, string];
        const b = bills.get(billId)!;
        b.cash_collected_at = new Date();
        b.cash_collected_by = staffId;
        if (!b.bill_requested_at) b.bill_requested_at = new Date();
        b.updated_at = new Date();
        return { rows: [b] };
      }

      if (sql.includes("UPDATE payment_attempts") && sql.includes("SET status = $2")) {
        const [id, status, reason] = params as [string, "failed" | "expired", string | null];
        const a = attempts.get(id)!;
        a.status = status;
        a.failure_reason = reason;
        a.updated_at = new Date();
        return { rows: [a] };
      }

      if (sql.includes("UPDATE bills") && sql.includes("SET status = 'paid'")) {
        const [billId, method] = params as [string, "cash" | "upi" | "card"];
        const b = bills.get(billId)!;
        b.status = "paid";
        b.paid_method = method;
        b.paid_at = new Date();
        b.updated_at = new Date();
        return { rows: [b] };
      }

      if (sql.includes("UPDATE table_sessions") && sql.includes("SET status = 'closed'")) {
        const sid = String(params?.[0] ?? "");
        const s = sessions.get(sid)!;
        s.status = "closed";
        s.closed_at = new Date();
        return { rows: [{ table_id: s.table_id }] };
      }

      if (sql.includes("UPDATE tables") && sql.includes("Needs cleaning")) {
        const tid = String(params?.[0] ?? "");
        tables.get(tid)!.status = "Needs cleaning";
        return { rows: [] };
      }

      if (sql.includes("SELECT timezone FROM restaurants")) {
        return { rows: [{ timezone: "Asia/Kolkata" }] };
      }

      if (sql.includes("GROUP BY paid_method")) {
        const startMs = params?.[0] ? new Date(String(params[0])).getTime() : -Infinity;
        const endMs = params?.[1] ? new Date(String(params[1])).getTime() : Infinity;
        const byMethod = new Map<"cash" | "upi" | "card", { count: number; total: number }>();
        for (const b of bills.values()) {
          if (b.status === "paid" && b.paid_method && b.paid_at) {
            const t = b.paid_at.getTime();
            if (t >= startMs && t < endMs) {
              const cur = byMethod.get(b.paid_method) ?? { count: 0, total: 0 };
              cur.count += 1;
              cur.total += b.total_paise;
              byMethod.set(b.paid_method, cur);
            }
          }
        }
        return {
          rows: [...byMethod.entries()].map(([paid_method, v]) => ({
            paid_method,
            cnt: v.count,
            total: v.total,
          })),
        };
      }

      if (sql.includes("FROM payment_attempts") && sql.includes("GROUP BY status")) {
        const startMs = params?.[0] ? new Date(String(params[0])).getTime() : -Infinity;
        const endMs = params?.[1] ? new Date(String(params[1])).getTime() : Infinity;
        const map = new Map<string, { count: number; total: number }>();
        for (const a of attempts.values()) {
          const t = a.created_at.getTime();
          if ((a.status === "pending" || a.status === "failed") && t >= startMs && t < endMs) {
            const cur = map.get(a.status) ?? { count: 0, total: 0 };
            cur.count += 1;
            cur.total += a.amount_paise;
            map.set(a.status, cur);
          }
        }
        return {
          rows: [...map.entries()].map(([status, v]) => ({
            status,
            cnt: v.count,
            total: v.total,
          })),
        };
      }

      return { rows: [] };
    },
    release: () => {},
  };

  const pool = {
    connect: async () => client,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_payment_attempt_by_provider_id")) {
        const pid = String(params?.[0] ?? "");
        const a = [...attempts.values()].find((x) => x.provider_payment_id === pid);
        return {
          rows: a
            ? [
                {
                  attempt_id: a.id,
                  restaurant_id: a.restaurant_id,
                  bill_id: a.bill_id,
                  amount_paise: a.amount_paise,
                  status: a.status,
                },
              ]
            : [],
        };
      }
      return { rows: [] };
    },
  };

  return { pool, sessions, tables, bills, attempts };
}

test("BillingService & PaymentsService enforce full-bill payments, pending locks, webhook matching, cash verification, session close, and daily report", async () => {
  assert.throws(() => new TestPaymentSimulatorAdapter("live"));

  const { pool, sessions, tables } = createBillingMemoryPool();
  const billingService = new BillingService(pool as never);
  const gateway = new TestPaymentSimulatorAdapter("test_only", TEST_SIMULATOR_WEBHOOK_SECRET);
  const paidEvents: string[] = [];
  const paymentsService = new PaymentsService(pool as never, gateway, billingService, {
    onBillPaid: (e) => {
      paidEvents.push(`${e.billId}:${e.paidMethod}`);
    },
  });

  // 1. Bill excludes Cancelled order (only 20000 + 10000 = 30000 + 5% GST 1500 = 31500)
  const bill1 = await billingService.recalculateAndGetBill(REST_ID, SESSION_1);
  assert.equal(bill1.subtotalPaise, 30000);
  assert.equal(bill1.taxPaise, 1500);
  assert.equal(bill1.totalPaise, 31500);

  // 2. Partial payment and cash-via-online rejected
  await assert.rejects(
    () =>
      paymentsService.createOnlineAttempt({
        restaurantId: REST_ID,
        tableSessionId: SESSION_1,
        method: "upi",
        amountPaise: 10000,
        idempotencyKey: "k-partial",
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "PARTIAL_PAYMENT_NOT_ALLOWED"
  );
  await assert.rejects(
    () =>
      paymentsService.createOnlineAttempt({
        restaurantId: REST_ID,
        tableSessionId: SESSION_1,
        method: "cash",
        amountPaise: 31500,
        idempotencyKey: "k-cash",
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "INVALID_PAYMENT_METHOD"
  );

  // 3. Pending online attempt blocks other attempts & cash verification
  const attempt1 = await paymentsService.createOnlineAttempt({
    restaurantId: REST_ID,
    tableSessionId: SESSION_1,
    method: "upi",
    amountPaise: 31500,
    idempotencyKey: "k-upi-1",
  });
  assert.equal(attempt1.status, "pending");

  await assert.rejects(
    () =>
      paymentsService.createOnlineAttempt({
        restaurantId: REST_ID,
        tableSessionId: SESSION_1,
        method: "card",
        amountPaise: 31500,
        idempotencyKey: "k-card-2",
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "PAYMENT_ATTEMPT_PENDING"
  );
  await assert.rejects(
    () =>
      paymentsService.verifyCashPayment({
        restaurantId: REST_ID,
        adminStaffId: ADMIN_ID,
        billId: bill1.id,
        idempotencyKey: "k-cash-blocked",
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "PAYMENT_PENDING"
  );

  // 4. Failed attempt via reconcile permits retry
  const failedAttempt = await paymentsService.reconcileAttempt({
    restaurantId: REST_ID,
    attemptId: attempt1.id,
    simulatedOutcome: "failed",
    allowSimulation: true,
  });
  assert.equal(failedAttempt.status, "failed");

  const attempt2 = await paymentsService.createOnlineAttempt({
    restaurantId: REST_ID,
    tableSessionId: SESSION_1,
    method: "card",
    amountPaise: 31500,
    idempotencyKey: "k-card-retry",
  });

  // 5. Webhook signature & mismatch checks, then verified webhook settles bill & closes session
  const badPayload = JSON.stringify({
    eventId: "evt-1",
    providerPaymentId: attempt2.providerPaymentId,
    billId: bill1.id,
    amountPaise: 999,
    status: "succeeded",
  });
  await assert.rejects(
    () =>
      paymentsService.handleWebhook({
        rawBody: badPayload,
        signature: "bad-sig",
        payload: JSON.parse(badPayload),
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "INVALID_WEBHOOK_SIGNATURE"
  );
  await assert.rejects(
    () =>
      paymentsService.handleWebhook({
        rawBody: badPayload,
        signature: gateway.signWebhookPayload(badPayload),
        payload: JSON.parse(badPayload),
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "PAYMENT_MISMATCH"
  );

  const goodPayload = JSON.stringify({
    eventId: "evt-2",
    providerPaymentId: attempt2.providerPaymentId,
    billId: bill1.id,
    amountPaise: 31500,
    status: "succeeded",
  });
  const whRes1 = await paymentsService.handleWebhook({
    rawBody: goodPayload,
    signature: gateway.signWebhookPayload(goodPayload),
    payload: JSON.parse(goodPayload),
  });
  assert.equal(whRes1.status, "succeeded");
  assert.equal(whRes1.deduplicated, false);

  // Duplicate webhook event is deduplicated
  const whRes2 = await paymentsService.handleWebhook({
    rawBody: goodPayload,
    signature: gateway.signWebhookPayload(goodPayload),
    payload: JSON.parse(goodPayload),
  });
  assert.equal(whRes2.deduplicated, true);

  assert.equal(sessions.get(SESSION_1)!.status, "closed");
  assert.equal(tables.get(TABLE_1)!.status, "Needs cleaning");

  // 6. Cash verification on SESSION_2: request bill -> choose cash -> cannot verify before collected -> collect -> verify
  const bill2 = await billingService.recalculateAndGetBill(REST_ID, SESSION_2);
  await assert.rejects(
    () =>
      paymentsService.verifyCashPayment({
        restaurantId: REST_ID,
        adminStaffId: ADMIN_ID,
        billId: bill2.id,
        idempotencyKey: "k-cash-premature",
      }),
    (err: unknown) => err instanceof PaymentsServiceError && err.code === "CASH_NOT_COLLECTED"
  );

  const requested2 = await billingService.requestBill(REST_ID, SESSION_2);
  assert.ok(requested2.billRequestedAt);

  const intent2 = await paymentsService.createCashIntent({
    restaurantId: REST_ID,
    tableSessionId: SESSION_2,
    idempotencyKey: "k-cash-intent-2",
  });
  assert.equal(intent2.bill.hasPendingCashAttempt, true);
  assert.equal(intent2.attempt.method, "cash");
  assert.equal(intent2.attempt.status, "pending");

  const collected2 = await paymentsService.markCashCollected({
    restaurantId: REST_ID,
    staffId: ADMIN_ID,
    billId: bill2.id,
  });
  assert.ok(collected2.bill.cashCollectedAt);
  assert.equal(collected2.bill.cashCollectedBy, ADMIN_ID);

  const cashRes = await paymentsService.verifyCashPayment({
    restaurantId: REST_ID,
    adminStaffId: ADMIN_ID,
    billId: bill2.id,
    idempotencyKey: "k-cash-2",
  });
  assert.equal(cashRes.bill.status, "paid");
  assert.equal(cashRes.bill.paidMethod, "cash");
  assert.equal(sessions.get(SESSION_2)!.status, "closed");
  assert.equal(paidEvents.length, 2);

  // 7. Daily report
  const report = await billingService.getDailySalesReport(REST_ID);
  assert.equal(report.paidBillCount, 2);
  assert.equal(report.grossTotalPaise, 31500 + 42000);
  assert.equal(report.byMethod.card.totalPaise, 31500);
  assert.equal(report.byMethod.cash.totalPaise, 42000);
  assert.equal(report.failedAttempts.count, 1);
  assert.equal(report.notice, "external refunds not included");
});

test("Billing HTTP routes enforce admin-only report & cash verification", async () => {
  const { pool } = createBillingMemoryPool();
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  let role: "waiter" | "admin" = "waiter";
  const mockPool = {
    ...pool,
    query: async (sql: string, params?: unknown[]) => {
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
      return pool.query(sql, params);
    },
  };

  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const waiterReport = await fetch(`${baseUrl}/api/admin/reports/daily`, {
      headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok` },
    });
    assert.equal(waiterReport.status, 403);

    const bill1 = await new BillingService(mockPool as never).recalculateAndGetBill(REST_ID, SESSION_1);
    const waiterVerify = await fetch(`${baseUrl}/api/admin/billing/${bill1.id}/pay-cash`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ idempotencyKey: "waiter-forbidden" }),
    });
    assert.equal(waiterVerify.status, 403);

    const waiterCollect = await fetch(`${baseUrl}/api/payments/${bill1.id}/cash-collected`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok`,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(waiterCollect.status, 200);

    role = "admin";
    const adminReport = await fetch(`${baseUrl}/api/admin/reports/daily`, {
      headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok` },
    });
    assert.equal(adminReport.status, 200);
    const body = (await adminReport.json()) as { report: { notice: string } };
    assert.equal(body.report.notice, "external refunds not included");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Payment simulator lock blocks guest simulatedOutcome and non-test_only modes", async () => {
  const { pool } = createBillingMemoryPool();
  const mockPool = {
    ...pool,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        return {
          rows: [
            {
              session_id: "sess-admin",
              restaurant_id: REST_ID,
              staff_id: ADMIN_ID,
              email: "admin@bistro.test",
              display_name: "Admin",
              role: "admin",
              is_active: true,
              expires_at: new Date(Date.now() + 3600_000),
              revoked_at: null,
            },
          ],
        };
      }
      if (sql.includes("lookup_guest_session_by_token_hash")) {
        return {
          rows: [
            {
              restaurant_id: REST_ID,
              table_session_id: SESSION_1,
              table_id: TABLE_1,
              table_number: "T1",
              session_status: "active",
              primary_diner_id: null,
              controller_revoked_at: null,
            },
          ],
        };
      }
      return pool.query(sql, params);
    },
  };

  // 1. In test_only mode, guest cannot supply simulatedOutcome (403)
  const testConfig = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const testApp = createApp(testConfig, { pool: mockPool as never });
  const testServer = testApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => testServer.once("listening", resolve));
  const testBaseUrl = `http://127.0.0.1:${(testServer.address() as AddressInfo).port}`;

  try {
    const guestRes = await fetch(`${testBaseUrl}/api/payments/00000000-0000-4000-8000-000000000099/reconcile`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=gtok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ simulatedOutcome: "succeeded" }),
    });
    assert.equal(guestRes.status, 403);
    const guestBody = (await guestRes.json()) as { error: { code: string } };
    assert.equal(guestBody.error.code, "SIMULATED_OUTCOME_FORBIDDEN");
  } finally {
    await new Promise<void>((resolve) => testServer.close(() => resolve()));
  }

  // 2. In gateway mode, admin simulatedOutcome is refused (403)
  const gwConfig = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "gateway",
  });
  const gwApp = createApp(gwConfig, { pool: mockPool as never });
  const gwServer = gwApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => gwServer.once("listening", resolve));
  const gwBaseUrl = `http://127.0.0.1:${(gwServer.address() as AddressInfo).port}`;

  try {
    const adminSimRes = await fetch(`${gwBaseUrl}/api/payments/00000000-0000-4000-8000-000000000099/reconcile`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=stok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ simulatedOutcome: "succeeded" }),
    });
    assert.equal(adminSimRes.status, 403);
    const adminSimBody = (await adminSimRes.json()) as { error: { code: string } };
    assert.equal(adminSimBody.error.code, "SIMULATOR_DISABLED");
  } finally {
    await new Promise<void>((resolve) => gwServer.close(() => resolve()));
  }

  // 3. In disabled (missing/unknown) mode, online payment creation is refused (403)
  const disabledConfig = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "unknown_value",
  });
  assert.equal(disabledConfig.paymentMode, "disabled");
  const disabledApp = createApp(disabledConfig, { pool: mockPool as never });
  const disabledServer = disabledApp.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => disabledServer.once("listening", resolve));
  const disabledBaseUrl = `http://127.0.0.1:${(disabledServer.address() as AddressInfo).port}`;

  try {
    const onlineRes = await fetch(`${disabledBaseUrl}/api/payments/online`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=gtok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ method: "upi", amountPaise: 10000, idempotencyKey: "k-dis-1" }),
    });
    assert.equal(onlineRes.status, 403);
    const onlineBody = (await onlineRes.json()) as { error: { code: string } };
    assert.equal(onlineBody.error.code, "ONLINE_PAYMENT_DISABLED");
  } finally {
    await new Promise<void>((resolve) => disabledServer.close(() => resolve()));
  }
});

test("SEC-02: guest reconcileAttempt enforces table_session_id ownership (returns 404 for non-owners)", async () => {
  const REST_OTHER = "99999999-9999-4999-8999-999999999999";
  const { pool } = createBillingMemoryPool();
  const billingService = new BillingService(pool as never);
  const gateway = new TestPaymentSimulatorAdapter("test_only", TEST_SIMULATOR_WEBHOOK_SECRET);
  const paymentsService = new PaymentsService(pool as never, gateway, billingService);

  await billingService.recalculateAndGetBill(REST_ID, SESSION_1);
  const attempt1 = await paymentsService.createOnlineAttempt({
    restaurantId: REST_ID,
    tableSessionId: SESSION_1,
    method: "upi",
    amountPaise: 31500,
    idempotencyKey: "k-own-1",
  });

  const mockPool = {
    ...pool,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        return {
          rows: [
            {
              session_id: "sess-admin",
              restaurant_id: REST_ID,
              staff_id: ADMIN_ID,
              email: "admin@bistro.test",
              display_name: "Admin",
              role: "admin",
              is_active: true,
              expires_at: new Date(Date.now() + 3600_000),
              revoked_at: null,
            },
          ],
        };
      }
      if (sql.includes("lookup_guest_session_by_token_hash")) {
        const tok = String(params?.[0] ?? "");
        const crypto = await import("node:crypto");
        const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
        if (tok === hash("owner-tok")) {
          return {
            rows: [
              {
                restaurant_id: REST_ID,
                table_session_id: SESSION_1,
                table_id: TABLE_1,
                table_number: "T1",
                session_status: "active",
                primary_diner_id: null,
                controller_revoked_at: null,
              },
            ],
          };
        }
        if (tok === hash("other-table-tok")) {
          return {
            rows: [
              {
                restaurant_id: REST_ID,
                table_session_id: SESSION_2,
                table_id: TABLE_2,
                table_number: "T2",
                session_status: "active",
                primary_diner_id: null,
                controller_revoked_at: null,
              },
            ],
          };
        }
        if (tok === hash("other-rest-tok")) {
          return {
            rows: [
              {
                restaurant_id: REST_OTHER,
                table_session_id: "88888888-8888-4888-8888-888888888888",
                table_id: "77777777-7777-4777-8777-777777777777",
                table_number: "T1",
                session_status: "active",
                primary_diner_id: null,
                controller_revoked_at: null,
              },
            ],
          };
        }
        return { rows: [] };
      }
      return pool.query(sql, params);
    },
  };

  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // (a) Owner guest session succeeds
    const ownerRes = await fetch(`${baseUrl}/api/payments/${attempt1.id}/reconcile`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=owner-tok`,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(ownerRes.status, 200);

    // (b) Guest from another table in the same restaurant gets 404
    const otherTableRes = await fetch(`${baseUrl}/api/payments/${attempt1.id}/reconcile`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=other-table-tok`,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(otherTableRes.status, 404);

    // (c) Guest from another restaurant gets 404
    const otherRestRes = await fetch(`${baseUrl}/api/payments/${attempt1.id}/reconcile`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=other-rest-tok`,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(otherRestRes.status, 404);

    // (d) Admin caller keeps tenant-wide access
    const adminRes = await fetch(`${baseUrl}/api/payments/${attempt1.id}/reconcile`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=admin-tok`,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(adminRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("SEC-15: payments webhook returns 400 MISSING_RAW_BODY when req.rawBody is missing", async () => {
  const express = (await import("express")).default;
  const { createPaymentsRouter } = await import("../payments/payments.routes.js");
  const { API_PATHS } = await import("@restaurant/shared");

  let handleWebhookCalled = false;
  const fakeService = {
    handleWebhook: async () => {
      handleWebhookCalled = true;
      return { deduplicated: false, status: "succeeded" };
    },
  };
  const app = express();
  // Intentionally do NOT attach req.rawBody
  app.use(express.json());
  app.use(createPaymentsRouter({} as never, fakeService as never));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const res = await fetch(`${baseUrl}${API_PATHS.PAYMENTS_WEBHOOK}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventId: "evt-missing-raw" }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error?: { code?: string } };
    assert.equal(body.error?.code, "MISSING_RAW_BODY");
    assert.equal(handleWebhookCalled, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("getDailySalesReport filters paid_at using restaurant timezone (00:30 IST and 23:30 IST)", async () => {
  const { pool, bills } = createBillingMemoryPool();
  const billingService = new BillingService(pool as never);

  // Payment at 2026-12-27 00:30 IST = 2026-12-26T19:00:00Z
  bills.set("bill-early-ist", {
    id: "bill-early-ist",
    restaurant_id: REST_ID,
    table_session_id: SESSION_1,
    subtotal_paise: 10000,
    tax_paise: 500,
    total_paise: 10500,
    status: "paid",
    paid_method: "upi",
    paid_at: new Date("2026-12-26T19:00:00.000Z"),
    bill_requested_at: null,
    cash_collected_at: null,
    cash_collected_by: null,
    created_at: new Date("2026-12-26T18:50:00.000Z"),
    updated_at: new Date("2026-12-26T19:00:00.000Z"),
  });

  // Payment at 2026-12-27 23:30 IST = 2026-12-27T18:00:00Z
  bills.set("bill-late-ist", {
    id: "bill-late-ist",
    restaurant_id: REST_ID,
    table_session_id: SESSION_2,
    subtotal_paise: 20000,
    tax_paise: 1000,
    total_paise: 21000,
    status: "paid",
    paid_method: "card",
    paid_at: new Date("2026-12-27T18:00:00.000Z"),
    bill_requested_at: null,
    cash_collected_at: null,
    cash_collected_by: null,
    created_at: new Date("2026-12-27T17:50:00.000Z"),
    updated_at: new Date("2026-12-27T18:00:00.000Z"),
  });

  // Payment at 2026-12-26 23:30 IST = 2026-12-26T18:00:00Z (belongs to Dec 26, NOT Dec 27)
  bills.set("bill-prev-ist", {
    id: "bill-prev-ist",
    restaurant_id: REST_ID,
    table_session_id: SESSION_1,
    subtotal_paise: 5000,
    tax_paise: 250,
    total_paise: 5250,
    status: "paid",
    paid_method: "cash",
    paid_at: new Date("2026-12-26T18:00:00.000Z"),
    bill_requested_at: null,
    cash_collected_at: null,
    cash_collected_by: null,
    created_at: new Date("2026-12-26T17:50:00.000Z"),
    updated_at: new Date("2026-12-26T18:00:00.000Z"),
  });

  const dec27 = await billingService.getDailySalesReport(REST_ID, "2026-12-27");
  assert.equal(dec27.date, "2026-12-27");
  assert.equal(dec27.timezone, "Asia/Kolkata");
  assert.equal(dec27.paidBillCount, 2);
  assert.equal(dec27.grossTotalPaise, 10500 + 21000);
  assert.equal(dec27.byMethod.upi.totalPaise, 10500);
  assert.equal(dec27.byMethod.card.totalPaise, 21000);
  assert.equal(dec27.byMethod.cash.count, 0);

  const dec26 = await billingService.getDailySalesReport(REST_ID, "2026-12-26");
  assert.equal(dec26.paidBillCount, 1);
  assert.equal(dec26.grossTotalPaise, 5250);
  assert.equal(dec26.byMethod.cash.totalPaise, 5250);

  const dec28 = await billingService.getDailySalesReport(REST_ID, "2026-12-28");
  assert.equal(dec28.paidBillCount, 0);
  assert.equal(dec28.grossTotalPaise, 0);
});

test("listAdminBills always includes unpaid bills and cursor-paginates paid bills by restaurant date", async () => {
  const { pool, bills } = createBillingMemoryPool();
  const billingService = new BillingService(pool as never);

  // Override client.query wrapper for open/paid queries used by listAdminBills
  const origConnect = pool.connect;
  pool.connect = async () => {
    const baseClient = await origConnect();
    return {
      ...baseClient,
      query: async (sql: string, params?: unknown[]) => {
        if (sql.includes("FROM bills b") && sql.includes("WHERE b.status <> 'paid'")) {
          const rows = [...bills.values()]
            .filter((b) => b.status !== "paid")
            .map((b) => ({ ...b, table_id: TABLE_1, table_number: "T1", gst_rate_bps: 500 }));
          return { rows };
        }
        if (sql.includes("FROM bills b") && sql.includes("WHERE b.status = 'paid'")) {
          const startMs = new Date(String(params?.[0])).getTime();
          const endMs = new Date(String(params?.[1])).getTime();
          const hasCursor = sql.includes("(b.paid_at, b.id) <");
          const cursorPaidAtMs = hasCursor ? new Date(String(params?.[2])).getTime() : Infinity;
          const cursorId = hasCursor ? String(params?.[3]) : "";
          const limitVal = Number(params?.[params.length - 1]);
          const rows = [...bills.values()]
            .filter((b) => b.status === "paid" && b.paid_at)
            .filter((b) => {
              const t = b.paid_at!.getTime();
              if (t < startMs || t >= endMs) return false;
              if (hasCursor) {
                if (t < cursorPaidAtMs) return true;
                if (t === cursorPaidAtMs && b.id < cursorId) return true;
                return false;
              }
              return true;
            })
            .sort((a, b) => {
              const diff = b.paid_at!.getTime() - a.paid_at!.getTime();
              return diff !== 0 ? diff : b.id.localeCompare(a.id);
            })
            .slice(0, limitVal)
            .map((b) => ({ ...b, table_id: TABLE_1, table_number: "T1", gst_rate_bps: 500 }));
          return { rows };
        }
        return baseClient.query(sql, params);
      },
    };
  };

  bills.set("open-1", {
    id: "open-1",
    restaurant_id: REST_ID,
    table_session_id: SESSION_1,
    subtotal_paise: 10000,
    tax_paise: 500,
    total_paise: 10500,
    status: "open",
    paid_method: null,
    paid_at: null,
    bill_requested_at: null,
    cash_collected_at: null,
    cash_collected_by: null,
    created_at: new Date("2026-12-20T10:00:00.000Z"),
    updated_at: new Date("2026-12-20T10:00:00.000Z"),
  });

  // 3 paid bills on 2026-12-27 IST + 1 on 2026-12-26 IST
  for (const [id, paidAt] of [
    ["paid-1", "2026-12-27T04:00:00.000Z"],
    ["paid-2", "2026-12-27T05:00:00.000Z"],
    ["paid-3", "2026-12-27T06:00:00.000Z"],
    ["paid-old", "2026-12-26T06:00:00.000Z"],
  ] as const) {
    bills.set(id, {
      id,
      restaurant_id: REST_ID,
      table_session_id: SESSION_2,
      subtotal_paise: 10000,
      tax_paise: 500,
      total_paise: 10500,
      status: "paid",
      paid_method: "upi",
      paid_at: new Date(paidAt),
      bill_requested_at: null,
      cash_collected_at: null,
      cash_collected_by: null,
      created_at: new Date(paidAt),
      updated_at: new Date(paidAt),
    });
  }

  // Waiter mode: unpaid only
  const waiterRes = await billingService.listAdminBills(REST_ID, {
    date: "2026-12-27",
    includePaid: false,
  });
  assert.deepEqual(waiterRes.bills.map((b) => b.id), ["open-1"]);
  assert.equal(waiterRes.nextCursor, null);

  // Page 1 (limit 2 paid bills): includes open-1 + newest 2 paid bills for Dec 27
  const page1 = await billingService.listAdminBills(REST_ID, {
    date: "2026-12-27",
    limit: 2,
  });
  assert.deepEqual(page1.bills.map((b) => b.id), ["open-1", "paid-3", "paid-2"]);
  assert.ok(page1.nextCursor);

  // Page 2: returns remaining paid bill only (no duplicate open-1, no paid-old)
  const page2 = await billingService.listAdminBills(REST_ID, {
    date: "2026-12-27",
    limit: 2,
    cursor: page1.nextCursor!,
  });
  assert.deepEqual(page2.bills.map((b) => b.id), ["paid-1"]);
  assert.equal(page2.nextCursor, null);

  // Invalid cursor rejected
  await assert.rejects(
    () => billingService.listAdminBills(REST_ID, { cursor: "not-valid-cursor" }),
    (err: unknown) => err instanceof Error && "code" in err && (err as { code: string }).code === "INVALID_CURSOR"
  );
});
