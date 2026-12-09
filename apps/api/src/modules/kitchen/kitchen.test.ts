import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../../middleware/staff-auth.middleware.js";
import { OrdersService, OrderServiceError } from "../orders/orders.service.js";
import { MenuService } from "../menu/menu.service.js";
import { KitchenService, KitchenServiceError } from "./kitchen.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const KITCHEN_ID = "kkkkkkkk-kkkk-4kkk-8kkk-kkkkkkkkkkkk";
const WAITER_ID = "wwwwwwww-wwww-4www-8www-wwwwwwwwwwww";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TABLE_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const TABLE_ID = "33333333-3333-4333-8333-333333333333";
const ORDER_1 = "44444444-4444-4444-8444-444444444441";
const ORDER_2 = "44444444-4444-4444-8444-444444444442";
const ORDER_3 = "44444444-4444-4444-8444-444444444443";
const ORDER_4 = "44444444-4444-4444-8444-444444444444";
const TICKET_1 = ORDER_1;
const TICKET_2 = ORDER_2;

interface OrderMem {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  table_id: string;
  table_number: string;
  assigned_waiter_id: string;
  status: string;
  is_updated: boolean;
  expected_ready_at: Date | null;
  cancel_acknowledged_at: Date | null;
  allergy_hold: boolean;
  allergy_details: string | null;
  allergy_checked_by: string | null;
  allergy_checked_at: Date | null;
  cancel_reason: string | null;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  created_at: Date;
  updated_at: Date;
}

function createKitchenTestPool() {
  const orders = new Map<string, OrderMem>([
    [
      ORDER_1,
      {
        id: ORDER_1,
        restaurant_id: REST_ID,
        table_session_id: TABLE_SESSION_ID,
        table_id: TABLE_ID,
        table_number: "T1",
        assigned_waiter_id: WAITER_ID,
        status: "Accepted",
        is_updated: true,
        expected_ready_at: null,
        cancel_acknowledged_at: null,
        allergy_hold: true,
        allergy_details: "No peanuts",
        allergy_checked_by: WAITER_ID,
        allergy_checked_at: new Date(),
        cancel_reason: null,
        subtotal_paise: 50000,
        tax_paise: 2500,
        total_paise: 52500,
        created_at: new Date("2026-12-08T10:00:00Z"),
        updated_at: new Date("2026-12-08T10:00:00Z"),
      },
    ],
    [
      ORDER_2,
      {
        id: ORDER_2,
        restaurant_id: REST_ID,
        table_session_id: TABLE_SESSION_ID,
        table_id: TABLE_ID,
        table_number: "T1",
        assigned_waiter_id: WAITER_ID,
        status: "Accepted",
        is_updated: false,
        expected_ready_at: null,
        cancel_acknowledged_at: null,
        allergy_hold: false,
        allergy_details: null,
        allergy_checked_by: null,
        allergy_checked_at: null,
        cancel_reason: null,
        subtotal_paise: 30000,
        tax_paise: 1500,
        total_paise: 31500,
        created_at: new Date("2026-12-08T10:05:00Z"),
        updated_at: new Date("2026-12-08T10:05:00Z"),
      },
    ],
    [
      ORDER_3,
      {
        id: ORDER_3,
        restaurant_id: REST_ID,
        table_session_id: TABLE_SESSION_ID,
        table_id: TABLE_ID,
        table_number: "T1",
        assigned_waiter_id: WAITER_ID,
        status: "Sent",
        is_updated: false,
        expected_ready_at: null,
        cancel_acknowledged_at: null,
        allergy_hold: false,
        allergy_details: null,
        allergy_checked_by: null,
        allergy_checked_at: null,
        cancel_reason: null,
        subtotal_paise: 10000,
        tax_paise: 500,
        total_paise: 10500,
        created_at: new Date("2026-12-08T09:50:00Z"),
        updated_at: new Date("2026-12-08T09:50:00Z"),
      },
    ],
    [
      ORDER_4,
      {
        id: ORDER_4,
        restaurant_id: REST_ID,
        table_session_id: TABLE_SESSION_ID,
        table_id: TABLE_ID,
        table_number: "T1",
        assigned_waiter_id: WAITER_ID,
        status: "Allergy check pending",
        is_updated: false,
        expected_ready_at: null,
        cancel_acknowledged_at: null,
        allergy_hold: true,
        allergy_details: "Shellfish",
        allergy_checked_by: null,
        allergy_checked_at: null,
        cancel_reason: null,
        subtotal_paise: 20000,
        tax_paise: 1000,
        total_paise: 21000,
        created_at: new Date("2026-12-08T09:55:00Z"),
        updated_at: new Date("2026-12-08T09:55:00Z"),
      },
    ],
  ]);

  const prepByOrder = new Map<string, number>([
    [ORDER_1, 18],
    [ORDER_2, 12],
  ]);

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("o.id AS order_id") && sql.includes("WHERE o.id = $1")) {
        const orderId = String(params?.[0] ?? "");
        const o = orders.get(orderId);
        if (!o) return { rows: [] };
        return {
          rows: [
            {
              id: o.id,
              restaurant_id: o.restaurant_id,
              order_id: o.id,
              table_session_id: o.table_session_id,
              table_id: o.table_id,
              table_number: o.table_number,
              is_updated: o.is_updated,
              allergy_hold: o.allergy_hold,
              allergy_details: o.allergy_details,
              order_status: o.status,
              expected_ready_at: o.expected_ready_at,
              cancel_acknowledged_at: o.cancel_acknowledged_at,
              created_at: o.created_at,
              updated_at: o.updated_at,
            },
          ],
        };
      }

      if (sql.includes("FROM orders o") && sql.includes("ORDER BY o.created_at ASC")) {
        const list = [...orders.values()]
          .filter(
            (o) =>
              o.status === "Accepted" ||
              o.status === "Preparing" ||
              o.status === "Ready" ||
              (o.status === "Cancelled" && o.cancel_acknowledged_at === null)
          )
          .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
        return {
          rows: list.map((o) => ({
            id: o.id,
            restaurant_id: o.restaurant_id,
            order_id: o.id,
            table_session_id: o.table_session_id,
            table_id: o.table_id,
            table_number: o.table_number,
            is_updated: o.is_updated,
            allergy_hold: o.allergy_hold,
            allergy_details: o.allergy_details,
            order_status: o.status,
            expected_ready_at: o.expected_ready_at,
            cancel_acknowledged_at: o.cancel_acknowledged_at,
            created_at: o.created_at,
            updated_at: o.updated_at,
          })),
        };
      }

      if (sql.includes("MAX(mi.prep_minutes)")) {
        const orderId = String(params?.[0] ?? "");
        return { rows: [{ max_prep_minutes: prepByOrder.get(orderId) ?? 10 }] };
      }

      if (sql.includes("UPDATE orders") && sql.includes("SET status = 'Preparing'")) {
        const orderId = String(params?.[0] ?? "");
        const minutes = Number(params?.[1] ?? 10);
        const o = orders.get(orderId)!;
        o.status = "Preparing";
        o.expected_ready_at = new Date(Date.now() + minutes * 60_000);
        o.updated_at = new Date();
        return { rows: [{ expected_ready_at: o.expected_ready_at, updated_at: o.updated_at }] };
      }

      if (sql.includes("UPDATE orders") && sql.includes("SET status = 'Ready'")) {
        const orderId = String(params?.[0] ?? "");
        const o = orders.get(orderId)!;
        o.status = "Ready";
        o.updated_at = new Date();
        return { rows: [{ updated_at: o.updated_at }] };
      }

      if (sql.includes("UPDATE orders") && sql.includes("SET cancel_acknowledged_at = now()")) {
        const orderId = String(params?.[0] ?? "");
        const o = orders.get(orderId)!;
        o.cancel_acknowledged_at = new Date();
        o.updated_at = new Date();
        return {
          rows: [{ cancel_acknowledged_at: o.cancel_acknowledged_at, updated_at: o.updated_at }],
        };
      }

      if (sql.includes("UPDATE orders") && sql.includes("SET status = 'Cancelled'")) {
        const [orderId, , reason] = params as [string, string, string];
        const o = orders.get(orderId)!;
        const wasAccepted = o.status === "Accepted";
        o.status = "Cancelled";
        o.cancel_reason = reason;
        o.allergy_details = null;
        o.cancel_acknowledged_at = wasAccepted ? null : new Date();
        o.updated_at = new Date();
        return { rows: [] };
      }

      if (sql.includes("FROM orders o") && sql.includes("WHERE o.id = $1")) {
        const orderId = String(params?.[0] ?? "");
        const o = orders.get(orderId);
        return { rows: o ? [o] : [] };
      }

      if (sql.includes("FROM payment_attempts")) {
        return { rows: [] };
      }

      if (sql.includes("FROM order_items")) {
        return {
          rows: [
            {
              id: "item-1",
              order_id: ORDER_1,
              menu_item_id: "menu-1",
              item_name_snapshot: "Paneer Tikka",
              unit_price_paise: 25000,
              quantity: 2,
              notes: "Extra mint chutney",
              gst_rate_bps: 500,
            },
          ],
        };
      }

      return { rows: [] };
    },
    release: () => {},
  };

  const pool = {
    connect: async () => client,
    query: async (sql: string) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  return { pool, orders };
}

test("KitchenService lists oldest-first, computes longest-item timer, transitions Ready, and serializes Start vs Admin Cancel", async () => {
  const { pool } = createKitchenTestPool();
  const events: string[] = [];
  const kitchenService = new KitchenService(pool as never, {
    onTicketStarted: (e) => {
      events.push(`started:${e.ticketId}`);
    },
    onTicketReady: (e) => {
      events.push(`ready:${e.ticketId}`);
    },
    onTicketCancelAcknowledged: (e) => {
      events.push(`ack:${e.ticketId}`);
    },
  });
  const ordersService = new OrdersService(pool as never, new MenuService(pool as never));

  // Oldest-first ordering: TICKET_1 (10:00) before TICKET_2 (10:05)
  const listed = await kitchenService.listTickets(REST_ID);
  assert.deepEqual(
    listed.map((t) => t.id),
    [TICKET_1, TICKET_2]
  );
  assert.equal(listed[0]?.allergyHold, true);
  assert.equal(listed[0]?.allergyDetails, "No peanuts");
  assert.equal(listed[0]?.isUpdated, true);

  // Start Preparing sets server expectedReadyAt using max prep minutes (18m)
  const beforeStart = Date.now();
  const started = await kitchenService.startTicket(REST_ID, KITCHEN_ID, TICKET_1);
  assert.equal(started.state, "preparing");
  assert.ok(started.expectedReadyAt);
  const diffMin = (new Date(started.expectedReadyAt).getTime() - beforeStart) / 60_000;
  assert.ok(diffMin >= 17.9 && diffMin <= 18.2);

  // Admin Cancel after Start Preparing is blocked
  await assert.rejects(
    () => ordersService.cancelOrder(REST_ID, ADMIN_ID, ORDER_1, "Guest changed mind"),
    (err: unknown) => err instanceof OrderServiceError && err.code === "CANCELLATION_BLOCKED_PREP_STARTED"
  );

  // Mark Ready transitions preparing -> ready
  const ready = await kitchenService.markTicketReady(REST_ID, KITCHEN_ID, TICKET_1);
  assert.equal(ready.state, "ready");

  // Admin Cancel on queued TICKET_2 succeeds, stays in list until chef acknowledges
  await ordersService.cancelOrder(REST_ID, ADMIN_ID, ORDER_2, "Out of stock");
  const afterCancel = await kitchenService.listTickets(REST_ID);
  const cancelledTicket = afterCancel.find((t) => t.id === TICKET_2);
  assert.equal(cancelledTicket?.state, "cancelled");
  assert.equal(cancelledTicket?.cancelAcknowledgedAt, null);

  // Subsequent Start on cancelled ticket fails
  await assert.rejects(
    () => kitchenService.startTicket(REST_ID, KITCHEN_ID, TICKET_2),
    (err: unknown) => err instanceof KitchenServiceError && err.code === "INVALID_TICKET_STATE"
  );

  // Acknowledge Cancel clears it from active queue
  await kitchenService.acknowledgeCancelledTicket(REST_ID, KITCHEN_ID, TICKET_2);
  const afterAck = await kitchenService.listTickets(REST_ID);
  assert.equal(afterAck.find((t) => t.id === TICKET_2), undefined);
  assert.deepEqual(events, [`started:${TICKET_1}`, `ready:${TICKET_1}`, `ack:${TICKET_2}`]);
});

test("Kitchen HTTP routes enforce kitchen-only mutations and kitchen/admin read access", async () => {
  const { pool } = createKitchenTestPool();
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });

  let currentRole: "kitchen" | "waiter" | "admin" = "waiter";
  const mockPool = {
    ...pool,
    query: async (sql: string) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        return {
          rows: [
            {
              session_id: "sess-1",
              restaurant_id: REST_ID,
              staff_id: currentRole === "kitchen" ? KITCHEN_ID : WAITER_ID,
              email: `${currentRole}@bistro.test`,
              display_name: currentRole,
              role: currentRole,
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
    // Waiter cannot view or mutate kitchen tickets
    currentRole = "waiter";
    const waiterGet = await fetch(`${baseUrl}/api/kitchen/tickets`, {
      headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok` },
    });
    assert.equal(waiterGet.status, 403);

    // Admin can GET, but cannot Start Preparing
    currentRole = "admin";
    const adminGet = await fetch(`${baseUrl}/api/kitchen/tickets`, {
      headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok` },
    });
    assert.equal(adminGet.status, 200);

    const adminStart = await fetch(`${baseUrl}/api/kitchen/tickets/${TICKET_1}/start`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok`,
        Origin: config.frontendOrigin,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(adminStart.status, 403);

    // Kitchen can Start Preparing
    currentRole = "kitchen";
    const kitchenStart = await fetch(`${baseUrl}/api/kitchen/tickets/${TICKET_1}/start`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=tok`,
        Origin: config.frontendOrigin,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(kitchenStart.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
