import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbBillForSession,
  getDbMenuItems,
} from "./helpers/db.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Paid Bill Refresh", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("diner pays via cash and refreshes /table/orders without seeing 'Control was transferred'", async ({
    browser,
    baseURL,
  }) => {
    const diner = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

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
        data: { expectedVersion: cart.version, idempotencyKey: `refresh-paid-${Date.now()}` },
      });
      expect(submitRes.status()).toBe(201);
      const orderId = (await submitRes.json()).order.id as string;

      const acceptRes = await waiter.request.post(`${API_PATHS.ORDERS_GUEST}/${orderId}/accept`, {
        headers: { "X-Requested-With": "fetch" },
      });
      expect(acceptRes.ok()).toBe(true);

      const dinerPage = await diner.newPage();
      await dinerPage.goto("/table/orders");
      await dinerPage.getByTestId("request-bill-btn").click();
      await dinerPage.getByTestId("pay-cash-btn").click();
      await expect(dinerPage.getByTestId("cash-pending-notice")).toBeVisible();

      const bill = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(bill).not.toBeNull();

      const collectRes = await waiter.request.post(
        `${API_PATHS.PAYMENTS_CASH_COLLECTED}/${bill!.id}/cash-collected`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(collectRes.ok()).toBe(true);

      const verifyRes = await admin.request.post(
        `${API_PATHS.BILLING_ADMIN}/${bill!.id}/pay-cash`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { idempotencyKey: `verify-refresh-${Date.now()}` },
        }
      );
      expect(verifyRes.ok()).toBe(true);

      // Before refresh: diner stays on PAID summary
      await expect(dinerPage.getByText("PAID (CASH)")).toBeVisible();

      // After refresh: diner must NOT see "Control was transferred"
      await dinerPage.reload();
      await expect(dinerPage.getByTestId("guest-session-ended")).toBeVisible();
      await expect(dinerPage.locator("body")).not.toContainText("Control was transferred");
      await expect(dinerPage.getByTestId("guest-session-ended")).toContainText(
        "Your table session has ended."
      );
    } finally {
      await diner.close();
      await waiter.close();
      await admin.close();
    }
  });
});
