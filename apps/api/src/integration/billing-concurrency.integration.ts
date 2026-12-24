import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { API_PATHS, type BillDto } from "@restaurant/shared";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { GUEST_SESSION_COOKIE_NAME } from "../middleware/guest-auth.middleware.js";
import { hashOpaqueToken } from "../modules/guest-sessions/guest-crypto.js";
import { BillingService } from "../modules/billing/billing.service.js";
import { computeTaxPaise } from "../modules/carts/carts.service.js";
import {
  applyMigrations,
  createAdminClient,
  createAppApiUserPool,
  resetTestDatabase,
} from "./test-db.js";

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

const RESTAURANT_ID = "44444444-4444-4444-8444-444444444400";
const OUTLET_ID = "44444444-4444-4444-8444-444444444401";
const CATEGORY_ID = "44444444-4444-4444-8444-444444444402";
const ITEM_ID = "44444444-4444-4444-8444-444444444403";
const GST_RATE_BPS = 500;
const SESSION_COUNT = 6;
const ROUNDS = 50;

function uuidFor(prefix: string, index: number): string {
  return `44444444-4444-4444-${prefix}-${String(index).padStart(12, "0")}`;
}

test(
  "billing concurrency: 24 parallel listAdminBills, recalculateAndGetBill, and GET /api/billing/current calls x 50 rounds produce zero errors and exact single bills",
  { skip: !TEST_DB_URL ? "TEST_DATABASE_URL not set" : false },
  async () => {
    const admin = await createAdminClient(TEST_DB_URL!);
    const sessionIds: string[] = [];
    const expectedSubtotalBySession = new Map<string, number>();
    const guestTokens: string[] = [];

    try {
      await resetTestDatabase(admin);
      await applyMigrations(admin);

      await admin.query(
        `INSERT INTO restaurants (id, slug, name) VALUES ($1, 'billing-race-bistro', 'Billing Race Bistro')`,
        [RESTAURANT_ID]
      );
      await admin.query(
        `INSERT INTO outlets (id, restaurant_id, name, gst_rate_bps) VALUES ($1, $2, 'Main', $3)`,
        [OUTLET_ID, RESTAURANT_ID, GST_RATE_BPS]
      );
      await admin.query(
        `INSERT INTO menu_categories (id, restaurant_id, name_en) VALUES ($1, $2, 'Mains')`,
        [CATEGORY_ID, RESTAURANT_ID]
      );
      await admin.query(
        `INSERT INTO menu_items (id, restaurant_id, category_id, name_en, price_paise, is_available)
         VALUES ($1, $2, $3, 'Curry', 10000, true)`,
        [ITEM_ID, RESTAURANT_ID, CATEGORY_ID]
      );

      for (let i = 1; i <= SESSION_COUNT; i += 1) {
        const tableId = uuidFor("8001", i);
        const sessionId = uuidFor("8002", i);
        const orderId = uuidFor("8003", i);
        const orderItemId = uuidFor("8004", i);
        const controllerToken = `billing-race-guest-token-${i}`;
        const qty = i;
        const unitPrice = 10000;
        const subtotal = qty * unitPrice;

        await admin.query(
          `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, status)
           VALUES ($1, $2, $3, $4, $5, 'Occupied')`,
          [tableId, RESTAURANT_ID, OUTLET_ID, `T${i}`, `qr-race-${i}`]
        );
        await admin.query(
          `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, status, controller_token_hash)
           VALUES ($1, $2, $3, $4, 'active', $5)`,
          [sessionId, RESTAURANT_ID, tableId, String(1000 + i), hashOpaqueToken(controllerToken)]
        );
        await admin.query(
          `INSERT INTO orders (id, restaurant_id, table_session_id, status, idempotency_key)
           VALUES ($1, $2, $3, 'Accepted', $4)`,
          [orderId, RESTAURANT_ID, sessionId, `idem-race-${i}`]
        );
        await admin.query(
          `INSERT INTO order_items (id, restaurant_id, order_id, menu_item_id, item_name_snapshot, unit_price_paise, quantity)
           VALUES ($1, $2, $3, $4, 'Curry', $5, $6)`,
          [orderItemId, RESTAURANT_ID, orderId, ITEM_ID, unitPrice, qty]
        );

        sessionIds.push(sessionId);
        guestTokens.push(controllerToken);
        expectedSubtotalBySession.set(sessionId, subtotal);
      }
    } finally {
      await admin.end();
    }

    const apiPool = await createAppApiUserPool(TEST_DB_URL!);
    const cleanupAdmin = await createAdminClient(TEST_DB_URL!);
    const billingService = new BillingService(apiPool);

    const config = loadApiConfig({
      NODE_ENV: "test",
      PROTOTYPE_DATA_MODE: "dummy",
      PAYMENT_MODE: "test_only",
      LOG_HASH_SECRET: "test-only-log-hash-secret-do-not-use-in-prod",
    });
    const app = createApp(config, { pool: apiPool });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Baseline single-call totals per session
      const baselineTotals = new Map<string, { subtotal: number; tax: number; total: number }>();
      for (const sid of sessionIds) {
        const single = await billingService.recalculateAndGetBill(RESTAURANT_ID, sid);
        const expectedSub = expectedSubtotalBySession.get(sid)!;
        const expectedTax = computeTaxPaise(expectedSub, GST_RATE_BPS);
        assert.equal(single.subtotalPaise, expectedSub);
        assert.equal(single.taxPaise, expectedTax);
        assert.equal(single.totalPaise, expectedSub + expectedTax);
        baselineTotals.set(sid, {
          subtotal: single.subtotalPaise,
          tax: single.taxPaise,
          total: single.totalPaise,
        });
      }

      for (let round = 1; round <= ROUNDS; round += 1) {
        await cleanupAdmin.query(`DELETE FROM bills WHERE restaurant_id = $1`, [RESTAURANT_ID]);

        const tasks: Array<Promise<unknown>> = [];
        for (let i = 0; i < 8; i += 1) {
          tasks.push(billingService.listAdminBills(RESTAURANT_ID));
        }
        for (let i = 0; i < 8; i += 1) {
          const sid = sessionIds[i % sessionIds.length]!;
          tasks.push(billingService.recalculateAndGetBill(RESTAURANT_ID, sid));
        }
        for (let i = 0; i < 8; i += 1) {
          const token = guestTokens[i % guestTokens.length]!;
          tasks.push(
            fetch(`${baseUrl}${API_PATHS.BILLING_GUEST}`, {
              headers: {
                Cookie: `${GUEST_SESSION_COOKIE_NAME}=${token}`,
                "X-Forwarded-For": `198.51.100.${(round % 200) + 1}`,
              },
            }).then(async (res) => {
              const text = await res.text();
              if (res.status !== 200) {
                throw new Error(`GET ${API_PATHS.BILLING_GUEST} failed (${res.status}): ${text}`);
              }
              return JSON.parse(text) as { bill: BillDto };
            })
          );
        }

        await Promise.all(tasks);

        const billsRes = await cleanupAdmin.query<{
          table_session_id: string;
          subtotal_paise: number;
          tax_paise: number;
          total_paise: number;
        }>(
          `SELECT table_session_id, subtotal_paise, tax_paise, total_paise
           FROM bills
           WHERE restaurant_id = $1
           ORDER BY table_session_id`,
          [RESTAURANT_ID]
        );

        assert.equal(
          billsRes.rows.length,
          SESSION_COUNT,
          `round ${round}: expected ${SESSION_COUNT} bills, got ${billsRes.rows.length}`
        );

        for (const row of billsRes.rows) {
          const expected = baselineTotals.get(row.table_session_id)!;
          assert.equal(row.subtotal_paise, expected.subtotal, `round ${round}: subtotal mismatch`);
          assert.equal(row.tax_paise, expected.tax, `round ${round}: tax mismatch`);
          assert.equal(row.total_paise, expected.total, `round ${round}: total mismatch`);
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await cleanupAdmin.end();
      await apiPool.end();
    }
  }
);
