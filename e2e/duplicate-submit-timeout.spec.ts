import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbMenuItems,
  getDbOrderCountForSession,
  getDbOrdersForSession,
  getDbPaymentAttemptsForBill,
} from "./helpers/db.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Idempotent Submit & Payment Retry After Timeout", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("retrying order submit with the same idempotencyKey after a simulated timeout creates only one order", async ({
    browser,
    baseURL,
  }) => {
    const diner = await createRoleContext(browser, "diner", baseURL);
    try {
      await joinTableAsController(diner, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const item = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;

      const addRes = await diner.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: item.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);
      const cart = (await addRes.json()).cart;

      const idempotencyKey = `e2e-timeout-submit-${Date.now()}`;

      // First submit succeeds on server (client simulates timeout by ignoring/losing response)
      const firstSubmit = await diner.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey },
      });
      expect(firstSubmit.status()).toBe(201);
      const firstOrder = (await firstSubmit.json()).order;

      // Retry with the exact same idempotencyKey returns the same order
      const retrySubmit = await diner.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey },
      });
      expect(retrySubmit.status()).toBe(201);
      const retryOrder = (await retrySubmit.json()).order;

      expect(retryOrder.id).toBe(firstOrder.id);
      const orderCount = await getDbOrderCountForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(orderCount).toBe(1);
    } finally {
      await diner.close();
    }
  });

  test("retrying online payment with the same idempotencyKey after a simulated timeout creates only one payment attempt", async ({
    browser,
    baseURL,
  }) => {
    const diner = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    try {
      await joinTableAsController(diner, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const item = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      const addRes = await diner.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: item.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);
      const cart = (await addRes.json()).cart;

      const submitRes = await diner.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey: `e2e-pay-order-${Date.now()}` },
      });
      expect(submitRes.status()).toBe(201);
      const order = (await submitRes.json()).order;

      const acceptRes = await waiter.request.post(`${API_PATHS.ORDERS_GUEST}/${order.id}/accept`, {
        headers: { "X-Requested-With": "fetch" },
      });
      expect(acceptRes.ok()).toBe(true);

      const billRes = await diner.request.get(API_PATHS.BILLING_GUEST);
      expect(billRes.ok()).toBe(true);
      const bill = (await billRes.json()).bill;

      const payKey = `e2e-timeout-pay-${Date.now()}`;
      const pay1 = await diner.request.post(API_PATHS.PAYMENTS_ONLINE, {
        headers: { "X-Requested-With": "fetch" },
        data: { method: "upi", amountPaise: bill.totalPaise, idempotencyKey: payKey },
      });
      expect(pay1.status()).toBe(201);
      const attempt1 = (await pay1.json()).attempt;

      const pay2 = await diner.request.post(API_PATHS.PAYMENTS_ONLINE, {
        headers: { "X-Requested-With": "fetch" },
        data: { method: "upi", amountPaise: bill.totalPaise, idempotencyKey: payKey },
      });
      expect(pay2.ok()).toBe(true);
      const attempt2 = (await pay2.json()).attempt;

      expect(attempt2.id).toBe(attempt1.id);
      const attempts = await getDbPaymentAttemptsForBill(bill.id);
      expect(attempts).toHaveLength(1);
    } finally {
      await diner.close();
      await waiter.close();
    }
  });

  test("UI reuses idempotencyKey when cart submit hits a lost response after server write", async ({
    browser,
    baseURL,
  }) => {
    const diner = await createRoleContext(browser, "diner", baseURL);
    try {
      await joinTableAsController(diner, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const item = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;
      const addRes = await diner.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: item.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);

      const seenKeys: string[] = [];
      let interceptOnce = true;

      const page = await diner.newPage();
      await page.route(`**${API_PATHS.CART_SUBMIT}`, async (route) => {
        const body = route.request().postDataJSON() as { idempotencyKey?: string };
        if (body?.idempotencyKey) seenKeys.push(body.idempotencyKey);
        if (interceptOnce) {
          interceptOnce = false;
          // Let the real server process and commit the order, then simulate a lost response
          await route.fetch();
          await route.abort("failed");
          return;
        }
        await route.continue();
      });

      await page.goto("/table/cart");
      await page.getByRole("button", { name: "Send Order to Waiter" }).click();
      // Retry click after simulated failure
      await expect(page.getByRole("button", { name: "Send Order to Waiter" })).toBeEnabled();
      await page.getByRole("button", { name: "Send Order to Waiter" }).click();
      await expect(page.getByText("Order Submitted (Sent)")).toBeVisible();

      expect(seenKeys.length).toBeGreaterThanOrEqual(2);
      expect(seenKeys[1]).toBe(seenKeys[0]);

      const dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders).toHaveLength(1);
    } finally {
      await diner.close();
    }
  });
});
