import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbMenuItems,
  getDbOpenCartState,
  getDbOrdersForSession,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Controller Transfer", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("waiter opens controller transfer: cart persists, old controller blocked, non-controller cannot trigger transfer, and new controller adds items and submits", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const diner2 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonFull = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // 1. Old controller (diner1) adds 1x Mutton Biryani (Full) to the shared cart
      const add1 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonFull.id, quantity: 1, expectedVersion: 0 },
      });
      expect(add1.ok()).toBe(true);

      const cartBeforeTransfer = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(cartBeforeTransfer).not.toBeNull();
      expect(cartBeforeTransfer!.items).toHaveLength(1);
      expect(cartBeforeTransfer!.items[0].nameEn).toBe("Mutton Biryani (Full)");
      expect(cartBeforeTransfer!.items[0].quantity).toBe(1);

      // 2. Non-controller guest (diner2) cannot trigger a transfer
      const nonControllerTransfer = await diner2.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/transfer-control`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { reason: "Unauthorized guest transfer" },
        }
      );
      expect(nonControllerTransfer.status()).toBe(401);

      // 3. Waiter triggers controller transfer on /waiter
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter");

      const t1Card = waiterPage.locator("article", {
        has: waiterPage.locator("strong", { hasText: /^Table T1$/ }),
      });
      await expect(t1Card).toContainText("Controller Active");
      await t1Card.getByRole("button", { name: "Transfer Control (10m)" }).click();

      await expect(waiterPage.locator(".alert-success")).toContainText(
        "Transfer window opened (10 min) for Table T1"
      );
      await expect(t1Card).toContainText("Waiting for controller");

      // 4. Old controller (diner1) can NO longer add items or submit
      const oldAddRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          menuItemId: alooBiryani.id,
          quantity: 1,
          expectedVersion: cartBeforeTransfer!.version,
        },
      });
      expect(oldAddRes.status()).toBe(401);

      const oldSubmitRes = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          expectedVersion: cartBeforeTransfer!.version,
          idempotencyKey: "old-controller-submit",
        },
      });
      expect(oldSubmitRes.status()).toBe(401);

      // 5. New guest (diner2) joins Table T1 and becomes the new controller
      const diner2Page = await diner2.newPage();
      const diner2Guard = attachPageErrorGuard(diner2Page);
      await diner2Page.goto(`/join?table=${E2E_FIXTURE.tables.t1.qrToken}`);
      await diner2Page.getByPlaceholder("4829").fill(E2E_FIXTURE.tables.t1.joinCode);
      await diner2Page.getByPlaceholder("+91 98765 43210").fill("+91 98765 43299");
      await diner2Page.getByRole("button", { name: "Join & Control Table" }).click();
      await expect(diner2Page.getByText("Controller for Table T1")).toBeVisible();

      // Cart persisted across controller transfer
      await diner2Page.goto("/table/cart");
      await expect(diner2Page.getByText("Mutton Biryani (Full)")).toBeVisible();

      const cartAfterTransfer = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(cartAfterTransfer).not.toBeNull();
      expect(cartAfterTransfer!.items).toHaveLength(1);
      expect(cartAfterTransfer!.items[0].quantity).toBe(1);

      // New controller can add items and submit the order
      const newAddRes = await diner2.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          menuItemId: alooBiryani.id,
          quantity: 1,
          expectedVersion: cartAfterTransfer!.version,
        },
      });
      expect(newAddRes.ok()).toBe(true);

      await diner2Page.reload();
      await expect(diner2Page.getByText("Aloo Biryani")).toBeVisible();
      await diner2Page.getByRole("button", { name: "Send Order to Waiter" }).click();
      await expect(diner2Page.getByText("Order Submitted (Sent)")).toBeVisible();

      const dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders).toHaveLength(1);
      expect(dbOrders[0].status).toBe("Sent");
      expect(dbOrders[0].items.map((i) => i.itemNameSnapshot).sort()).toEqual([
        "Aloo Biryani",
        "Mutton Biryani (Full)",
      ]);

      waiterGuard.assertNoUnexpectedErrors();
      diner2Guard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await diner2.close();
      await waiter.close();
    }
  });
});
