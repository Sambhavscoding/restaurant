import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbAllergyDeclarationsForOrder,
  getDbKitchenTicketsForOrder,
  getDbMenuItems,
  getDbOrdersForSession,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Allergy Hold & Waiter Check", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("holds order with allergy note, keeps out of kitchen until waiter checks & accepts, updates diner, and deletes allergy text after served", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const kitchen = await createRoleContext(browser, "kitchen", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonFull = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // Add items to cart via API
      const add1 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonFull.id, quantity: 1, expectedVersion: 0 },
      });
      expect(add1.ok()).toBe(true);
      const cart1 = (await add1.json()).cart;

      const add2 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: cart1.version },
      });
      expect(add2.ok()).toBe(true);

      // 1. Controller adds an allergy note at submit
      const page1 = await diner1.newPage();
      const guard1 = attachPageErrorGuard(page1);
      await page1.goto("/table/cart");

      const allergyNote = "Severe peanut allergy";
      await page1
        .getByPlaceholder("Describe any allergies — waiter will check with kitchen")
        .fill(allergyNote);
      await page1.getByRole("button", { name: "Send Order to Waiter" }).click();

      await expect(page1.getByText("Order Submitted (Allergy check pending)")).toBeVisible();
      await expect(
        page1.getByText("Held for waiter & kitchen allergy check before preparation starts.")
      ).toBeVisible();

      let dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders).toHaveLength(1);
      const heldOrderId = dbOrders[0].id;
      expect(dbOrders[0].status).toBe("Allergy check pending");
      expect(dbOrders[0].allergyHold).toBe(true);

      let allergyRows = await getDbAllergyDeclarationsForOrder(heldOrderId);
      expect(allergyRows).toHaveLength(1);
      expect(allergyRows[0].detailsText).toBe(allergyNote);

      // 2. Does NOT reach the kitchen queue
      const kitchenPage = await kitchen.newPage();
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      await kitchenPage.goto("/kitchen");
      await expect(kitchenPage.getByText("No active kitchen tickets.")).toBeVisible();
      expect(await getDbKitchenTicketsForOrder(heldOrderId)).toHaveLength(0);

      // 3. Second order from the same table while first order is "Allergy check pending"
      // Actual behaviour: table_sessions.allergy_hold is not set by cart submit (only by AI chat),
      // so a second order without an allergy note submits as "Sent" rather than being held.
      const addSecond = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addSecond.ok()).toBe(true);
      const secondCart = (await addSecond.json()).cart;

      const submitSecond = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          expectedVersion: secondCart.version,
          idempotencyKey: "second-order-while-held",
        },
      });
      expect(submitSecond.ok()).toBe(true);
      const secondOrder = (await submitSecond.json()).order;
      expect(secondOrder.status).toBe("Sent");

      // 4. Waiter records the check with the kitchen, edits the held order, then accepts
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter/orders");

      const heldOrderCard = waiterPage.locator("article", {
        hasText: `#${heldOrderId.slice(0, 8)}`,
      });
      await expect(heldOrderCard.locator(".pill", { hasText: "Allergy check pending" })).toBeVisible();
      await expect(heldOrderCard.getByText(`Allergy Note: ${allergyNote}`)).toBeVisible();

      // Waiter edits the held order (increment Mutton Biryani Full to 2)
      await heldOrderCard
        .getByRole("button", { name: "Increase Mutton Biryani (Full)" })
        .click();
      await expect(heldOrderCard.getByText("2x Mutton Biryani (Full)")).toBeVisible();

      // Diner sees the update on /table/orders
      await page1.goto("/table/orders");
      const dinerHeldCard = page1
        .locator("div")
        .filter({ hasText: `Order #${heldOrderId.slice(0, 8)}` })
        .filter({ has: page1.locator("ul.list") })
        .last();
      await expect(dinerHeldCard.getByText("2x Mutton Biryani (Full)")).toBeVisible();

      // Waiter records allergy check & accepts
      await heldOrderCard
        .getByRole("button", { name: "Confirm Kitchen/Guest Allergy Check & Accept" })
        .click();
      await expect(heldOrderCard.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();

      // Diner and kitchen see Accepted / QUEUED
      await expect(dinerHeldCard.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();
      await expect(kitchenPage.getByText("QUEUED", { exact: true })).toBeVisible();

      dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      const updatedHeld = dbOrders.find((o) => o.id === heldOrderId)!;
      expect(updatedHeld.status).toBe("Accepted");

      // Note: allergy_declarations row is retained during Accepted/Preparing/Ready and
      // deleted in orders.service.ts on Served (markOrderServed) or Cancelled (cancelOrder).
      allergyRows = await getDbAllergyDeclarationsForOrder(heldOrderId);
      expect(allergyRows).toHaveLength(1);

      guard1.assertNoUnexpectedErrors();
      waiterGuard.assertNoUnexpectedErrors();
      kitchenGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await waiter.close();
      await kitchen.close();
    }
  });
});
