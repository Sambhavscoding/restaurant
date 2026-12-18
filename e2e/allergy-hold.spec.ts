import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbAllergyDeclarationsForOrder,
  getDbKitchenTicketsForOrder,
  getDbMenuItems,
  getDbOrdersForSession,
  getDbTableSessionAllergyHold,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Allergy Hold & Waiter Check", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("holds table & orders on allergy submit, holds second order, clears on waiter check, and deletes allergy text on Served", async ({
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

      // 1. Controller adds an allergy note at submit -> holds order AND table session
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

      let sessionHold = await getDbTableSessionAllergyHold(E2E_FIXTURE.tables.t1.sessionId);
      expect(sessionHold.allergyHold).toBe(true);

      let allergyRows = await getDbAllergyDeclarationsForOrder(heldOrderId);
      expect(allergyRows).toHaveLength(1);
      expect(allergyRows[0].detailsText).toBe(allergyNote);

      // 2. Does NOT reach the kitchen queue
      const kitchenPage = await kitchen.newPage();
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      await kitchenPage.goto("/kitchen");
      await expect(kitchenPage.getByText("No active kitchen tickets.")).toBeVisible();
      expect(await getDbKitchenTicketsForOrder(heldOrderId)).toHaveLength(0);

      // 3. Second order from the same table without an allergy note is ALSO held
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
      expect(secondOrder.status).toBe("Allergy check pending");
      expect(secondOrder.allergyHold).toBe(true);
      expect(await getDbAllergyDeclarationsForOrder(secondOrder.id)).toHaveLength(0);
      expect(await getDbKitchenTicketsForOrder(secondOrder.id)).toHaveLength(0);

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

      // Diner sees the table allergy banner and the edited item on /table/orders
      await page1.goto("/table/orders");
      await expect(page1.getByTestId("diner-table-allergy-banner")).toBeVisible();
      const dinerHeldCard = page1
        .locator("div")
        .filter({ hasText: `Order #${heldOrderId.slice(0, 8)}` })
        .filter({ has: page1.locator("ul.list") })
        .last();
      await expect(dinerHeldCard.getByText("2x Mutton Biryani (Full)")).toBeVisible();

      // Waiter records allergy check & accepts -> clears table hold and records actor
      await heldOrderCard
        .getByRole("button", { name: "Confirm Kitchen/Guest Allergy Check & Accept" })
        .click();
      await expect(heldOrderCard.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();

      sessionHold = await getDbTableSessionAllergyHold(E2E_FIXTURE.tables.t1.sessionId);
      expect(sessionHold.allergyHold).toBe(false);
      expect(sessionHold.allergyHoldClearedBy).toBe(E2E_FIXTURE.staff.waiter.id);

      // Diner and kitchen see Accepted / QUEUED
      await expect(dinerHeldCard.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();
      await expect(kitchenPage.getByText("QUEUED", { exact: true })).toBeVisible();

      // 5. Third order submitted after hold is cleared is NOT held (goes straight to Sent)
      const addThird = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addThird.ok()).toBe(true);
      const thirdCart = (await addThird.json()).cart;

      const submitThird = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          expectedVersion: thirdCart.version,
          idempotencyKey: "third-order-after-clear",
        },
      });
      expect(submitThird.ok()).toBe(true);
      const thirdOrder = (await submitThird.json()).order;
      expect(thirdOrder.status).toBe("Sent");
      expect(thirdOrder.allergyHold).toBe(false);

      // 6. Kitchen starts & marks Ready, waiter clicks Mark Served -> allergy text deleted from DB
      const startRes = await kitchen.request.post(
        `${API_PATHS.KITCHEN_TICKETS}/${heldOrderId}/start`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(startRes.ok()).toBe(true);

      const readyRes = await kitchen.request.post(
        `${API_PATHS.KITCHEN_TICKETS}/${heldOrderId}/ready`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(readyRes.ok()).toBe(true);

      await waiterPage.reload();
      await waiterPage.getByTestId(`waiter-mark-served-${heldOrderId}`).click();
      await expect(heldOrderCard.locator(".pill", { hasText: /^Served$/ })).toBeVisible();

      dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders.find((o) => o.id === heldOrderId)?.status).toBe("Served");
      allergyRows = await getDbAllergyDeclarationsForOrder(heldOrderId);
      expect(allergyRows).toHaveLength(0);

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
