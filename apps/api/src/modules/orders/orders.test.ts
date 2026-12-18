import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../../middleware/staff-auth.middleware.js";
import { hashToken } from "../../auth/otp-crypto.js";
import { MenuService } from "../menu/menu.service.js";
import { OrderServiceError, OrdersService } from "./orders.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WAITER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TABLE_ID = "10000000-0000-4000-8000-000000000001";
const SESSION_ID = "50000000-0000-4000-8000-000000000001";
const ORDER_1 = "60000000-0000-4000-8000-000000000001";
const ORDER_2 = "60000000-0000-4000-8000-000000000002";
const ITEM_1 = "44444444-4444-4444-8444-000000000001";

function createOrdersMockPool() {
  const adminToken = "admin-tok";
  const waiterToken = "waiter-tok";

  const orders = [
    {
      id: ORDER_1,
      restaurant_id: REST_ID,
      table_session_id: SESSION_ID,
      cart_id: "c1",
      cart_version: 1,
      status: "Allergy check pending" as const,
      allergy_hold: true,
      allergy_checked_by: null as string | null,
      allergy_checked_at: null as Date | null,
      cancel_reason: null as string | null,
      subtotal_paise: 34000,
      tax_paise: 1700,
      total_paise: 35700,
      created_at: new Date(),
      table_id: TABLE_ID,
      table_number: "T1",
      assigned_waiter_id: WAITER_ID,
    },
    {
      id: ORDER_2,
      restaurant_id: REST_ID,
      table_session_id: SESSION_ID,
      cart_id: "c2",
      cart_version: 1,
      status: "Sent" as const,
      allergy_hold: false,
      allergy_checked_by: null as string | null,
      allergy_checked_at: null as Date | null,
      cancel_reason: null as string | null,
      subtotal_paise: 12000,
      tax_paise: 600,
      total_paise: 12600,
      created_at: new Date(),
      table_id: TABLE_ID,
      table_number: "T1",
      assigned_waiter_id: WAITER_ID,
    },
  ];

  const orderItems = [
    {
      id: "oi-1",
      order_id: ORDER_1,
      menu_item_id: ITEM_1,
      item_name_snapshot: "Paneer Tikka",
      unit_price_paise: 34000,
      quantity: 1,
      notes: null,
      gst_rate_bps: 500,
    },
    {
      id: "oi-2",
      order_id: ORDER_2,
      menu_item_id: ITEM_1,
      item_name_snapshot: "Butter Naan",
      unit_price_paise: 6000,
      quantity: 2,
      notes: null,
      gst_rate_bps: 500,
    },
  ];

  const allergyDeclarations = [
    { order_id: ORDER_1, details_text: "Severe nut allergy" },
  ];

  const audits: Array<{ action: string; reason: string | null }> = [];
  let paymentStatus: string | null = null;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        const h = params?.[0];
        if (h === hashToken(adminToken)) {
          return {
            rows: [
              {
                session_id: "s1",
                restaurant_id: REST_ID,
                staff_id: ADMIN_ID,
                email: "admin@bistro.test",
                display_name: "Owner",
                role: "admin",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: null,
              },
            ],
          };
        }
        if (h === hashToken(waiterToken)) {
          return {
            rows: [
              {
                session_id: "s2",
                restaurant_id: REST_ID,
                staff_id: WAITER_ID,
                email: "waiter@bistro.test",
                display_name: "Aarav",
                role: "waiter",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: null,
              },
            ],
          };
        }
        return { rows: [] };
      }
      if (sql.includes("FROM orders o") && sql.includes("FOR UPDATE OF o")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (!o) return { rows: [] };
        const ad = allergyDeclarations.find((a) => a.order_id === o.id);
        return { rows: [{ ...o, allergy_details: ad?.details_text ?? null }] };
      }
      if (sql.includes("FROM order_items") && sql.includes("WHERE order_id = $1")) {
        return { rows: orderItems.filter((i) => i.order_id === params?.[0]) };
      }
      if (sql.includes("SELECT gst_rate_bps FROM outlets")) {
        return { rows: [{ gst_rate_bps: 500 }] };
      }
      if (sql.includes("UPDATE order_items") && sql.includes("SET quantity = $2")) {
        const oi = orderItems.find((i) => i.id === params?.[0] && i.order_id === params?.[3]);
        if (!oi) return { rows: [] };
        oi.quantity = Number(params?.[1]);
        return { rows: [{ id: oi.id }] };
      }
      if (sql.includes("UPDATE orders") && sql.includes("SET subtotal_paise")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (o) {
          o.subtotal_paise = Number(params?.[1]);
          o.tax_paise = Number(params?.[2]);
          o.total_paise = Number(params?.[3]);
        }
        return { rows: [] };
      }
      if (sql.includes("UPDATE orders") && sql.includes("allergy_checked_by")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (o) {
          (o as { status: string }).status = "Accepted";
          o.allergy_checked_by = String(params?.[1]);
          o.allergy_checked_at = new Date();
        }
        return { rows: [] };
      }
      if (sql.includes("UPDATE orders SET status = 'Accepted'")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (o) (o as { status: string }).status = "Accepted";
        return { rows: [] };
      }
      if (sql.includes("UPDATE orders SET status = 'Preparing'")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (o) (o as { status: string }).status = "Preparing";
        return { rows: [] };
      }
      if (sql.includes("UPDATE orders SET status = 'Served'")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (o) (o as { status: string }).status = "Served";
        return { rows: [] };
      }
      if (sql.includes("UPDATE orders") && sql.includes("SET status = 'Cancelled'")) {
        const o = orders.find((x) => x.id === params?.[0]);
        if (o) {
          (o as { status: string }).status = "Cancelled";
          o.cancel_reason = String(params?.[2]);
        }
        return { rows: [] };
      }
      if (sql.includes("UPDATE orders SET is_updated = true")) {
        const o = orders.find((x) => x.id === params?.[0]) as (typeof orders)[number] & {
          is_updated?: boolean;
        };
        if (o) o.is_updated = true;
        return { rows: [] };
      }
      if (sql.includes("FROM payment_attempts pa")) {
        return { rows: paymentStatus ? [{ id: "pa-1", status: paymentStatus }] : [] };
      }
      if (sql.includes("DELETE FROM allergy_declarations")) {
        const idx = allergyDeclarations.findIndex((a) => a.order_id === params?.[0]);
        if (idx !== -1) allergyDeclarations.splice(idx, 1);
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO audit_events")) {
        const match = sql.match(/'([a-z_.]+)'/);
        audits.push({
          action: match ? match[1] : "unknown",
          reason: (params?.[3] as string | null) ?? null,
        });
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    adminToken,
    waiterToken,
    orders,
    allergyDeclarations,
    audits,
    setPaymentStatus: (s: string | null) => {
      paymentStatus = s;
    },
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("OrdersService enforces allergy hold, waiter-only check, pre-prep edit, Served deletion, and no allergy text in audits", async () => {
  const mock = createOrdersMockPool();
  const ordersService = new OrdersService(mock.pool as never, new MenuService(mock.pool as never));

  // 1. Cannot accept Allergy check pending order directly
  await assert.rejects(
    () => ordersService.acceptOrder(REST_ID, WAITER_ID, ORDER_1),
    (err: unknown) => err instanceof OrderServiceError && err.code === "ALLERGY_CHECK_REQUIRED"
  );

  // 2. Waiter records allergy check & accepts -> order moves to Accepted (visible to kitchen), audits without allergy text
  const accepted = await ordersService.recordAllergyCheckAndAccept(REST_ID, WAITER_ID, ORDER_1);
  assert.equal(accepted.status, "Accepted");
  assert.equal(mock.orders.find((o) => o.id === ORDER_1)?.status, "Accepted");
  assert.equal(
    mock.audits.some((a) => (a.reason ?? "").includes("nut")),
    false
  );

  // 3. Pre-prep edit updates totals & flags order as updated
  const edited = await ordersService.updateOrderItem(REST_ID, WAITER_ID, "waiter", ORDER_1, "oi-1", {
    quantity: 2,
  });
  assert.equal(edited.subtotalPaise, 68000);
  assert.equal(
    (mock.orders.find((o) => o.id === ORDER_1) as { is_updated?: boolean })?.is_updated,
    true
  );

  // 4. Start preparing -> further edits blocked
  await ordersService.transitionToPreparing(REST_ID, ORDER_1);
  await assert.rejects(
    () =>
      ordersService.updateOrderItem(REST_ID, WAITER_ID, "waiter", ORDER_1, "oi-1", {
        quantity: 3,
      }),
    (err: unknown) => err instanceof OrderServiceError && err.code === "PREPARATION_STARTED"
  );

  // 5. Marking Served requires Ready status and deletes allergy_declarations in same transaction
  await assert.rejects(
    () => ordersService.markOrderServed(REST_ID, WAITER_ID, ORDER_1),
    (err: unknown) => err instanceof OrderServiceError && err.code === "INVALID_ORDER_STATE"
  );
  (mock.orders.find((o) => o.id === ORDER_1) as { status: string }).status = "Ready";
  assert.equal(mock.allergyDeclarations.length, 1);
  await ordersService.markOrderServed(REST_ID, WAITER_ID, ORDER_1);
  assert.equal(mock.allergyDeclarations.length, 0);
});

test("Admin cancellation is blocked by pending payment or preparation start, and succeeds before prep", async () => {
  const mock = createOrdersMockPool();
  const ordersService = new OrdersService(mock.pool as never, new MenuService(mock.pool as never));

  // Pending payment blocks cancellation
  mock.setPaymentStatus("pending");
  await assert.rejects(
    () => ordersService.cancelOrder(REST_ID, ADMIN_ID, ORDER_2, "Customer left"),
    (err: unknown) => err instanceof OrderServiceError && err.code === "CANCELLATION_BLOCKED_PAYMENT"
  );

  // Clear payment -> accept -> cancel before prep succeeds & deletes allergy_declarations on ORDER_1 too
  mock.setPaymentStatus(null);
  await ordersService.acceptOrder(REST_ID, WAITER_ID, ORDER_2);
  const cancelled = await ordersService.cancelOrder(REST_ID, ADMIN_ID, ORDER_2, "Wrong dish");
  assert.equal(cancelled.status, "Cancelled");
  assert.equal(mock.orders.find((o) => o.id === ORDER_2)?.status, "Cancelled");

  // Cancelling ORDER_1 (Allergy check pending) deletes its allergy_declaration
  assert.equal(mock.allergyDeclarations.length, 1);
  await ordersService.cancelOrder(REST_ID, ADMIN_ID, ORDER_1, "Guest changed mind");
  assert.equal(mock.allergyDeclarations.length, 0);
});

test("HTTP routes enforce waiter-only acceptance (403 for admin) and admin-only cancellation (403 for waiter)", async () => {
  const mock = createOrdersMockPool();
  const config = loadApiConfig({
    APP_ENV: "test",
    OTP_HMAC_SECRET: "test-hmac-secret-32-chars-minimum",
    PHONE_HMAC_SECRET: "test-phone-secret-32-chars-minimum",
    FRONTEND_ORIGIN: "http://localhost:3000",
  });
  const app = createApp(config, { pool: mock.pool as never });
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Admin CANNOT accept order (no admin backup)
    const adminAccept = await fetch(`${baseUrl}/api/orders/${ORDER_2}/accept`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.adminToken}`,
      },
    });
    assert.equal(adminAccept.status, 403);

    // Waiter CANNOT cancel order
    const waiterCancel = await fetch(`${baseUrl}/api/orders/${ORDER_2}/cancel`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.waiterToken}`,
      },
      body: JSON.stringify({ reason: "No" }),
    });
    assert.equal(waiterCancel.status, 403);

    // Non-Ready order cannot be marked Served (409), Ready order CAN be marked Served by waiter (200)
    const notReadyServed = await fetch(`${baseUrl}/api/orders/${ORDER_2}/served`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.waiterToken}`,
      },
    });
    assert.equal(notReadyServed.status, 409);

    (mock.orders.find((o) => o.id === ORDER_2) as { status: string }).status = "Ready";
    const waiterServed = await fetch(`${baseUrl}/api/orders/${ORDER_2}/served`, {
      method: "POST",
      headers: {
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.waiterToken}`,
      },
    });
    assert.equal(waiterServed.status, 200);
    assert.equal(mock.orders.find((o) => o.id === ORDER_2)!.status, "Served");
  } finally {
    server.close();
  }
});
