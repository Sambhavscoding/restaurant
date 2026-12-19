import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbKitchenTicketsForOrder,
  getDbMenuItems,
  getDbOrdersForSession,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Order Submit & Waiter Accept", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("controller submits once on double-click, waiter edits and accepts, kitchen sees only after accept, and non-controller cannot submit", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const diner2 = await createRoleContext(browser, "diner", baseURL);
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
      const muttonKasha2 = dbMenu.find((m) => m.nameEn === "Mutton Kasha (2Pc.)")!;

      // Seed cart via API (reusing helper flow, not repeating tap-menu UI)
      const add1 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonFull.id, quantity: 2, expectedVersion: 0 },
      });
      expect(add1.ok()).toBe(true);
      const cart1 = (await add1.json()).cart;

      const add2 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: cart1.version },
      });
      expect(add2.ok()).toBe(true);

      const page1 = await diner1.newPage();
      const guard1 = attachPageErrorGuard(page1);
      await page1.goto("/table/cart");

      // 1. Notice shown exactly once before placing
      const noticeLocator = page1.getByText(
        "Once preparation starts, your order cannot be cancelled."
      );
      await expect(noticeLocator).toHaveCount(1);
      await expect(noticeLocator).toBeVisible();

      // 2. Double-clicking submit creates only one order
      await page1.getByRole("button", { name: "Send Order to Waiter" }).dblclick();
      await expect(page1.getByText("Order Submitted (Sent)")).toBeVisible();

      let dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders).toHaveLength(1);
      const orderId = dbOrders[0].id;
      expect(dbOrders[0].status).toBe("Sent");

      // 3. Diner order page shows Sent
      await page1.goto("/table/orders");
      await expect(page1.getByText(`Order #${orderId.slice(0, 8)}`)).toBeVisible();
      await expect(page1.locator(".pill", { hasText: /^Sent$/ })).toBeVisible();
      await expect(page1.getByText("2x Mutton Biryani (Full)")).toBeVisible();
      await expect(page1.getByText("1x Aloo Biryani")).toBeVisible();

      // 4. Waiter orders screen shows Sent
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter/orders");
      await expect(waiterPage.getByText(`#${orderId.slice(0, 8)}`)).toBeVisible();
      await expect(waiterPage.locator(".pill", { hasText: /^Sent$/ })).toBeVisible();

      // 5. Kitchen screen does NOT show the order before acceptance
      const kitchenPage = await kitchen.newPage();
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      await kitchenPage.goto("/kitchen");
      await expect(kitchenPage.getByText("No active kitchen tickets.")).toBeVisible();
      expect(await getDbKitchenTicketsForOrder(orderId)).toHaveLength(0);

      // 6. Waiter edits the order before preparation via UI (add, change quantity, remove)
      await waiterPage.getByTestId(`waiter-add-item-toggle-${orderId}`).click();
      const picker = waiterPage.getByTestId(`waiter-add-picker-${orderId}`);
      await expect(picker).toBeVisible();

      // Sold-out item is excluded from the picker, and unverified item shows allergen badge
      await expect(picker.getByText("Mutton Rezala")).toHaveCount(0);
      await expect(
        waiterPage
          .getByTestId(`waiter-picker-item-${orderId}-${muttonFull.id}`)
          .getByTestId("allergen-status-badge")
      ).toHaveText("Allergen info not confirmed - ask staff");

      await waiterPage.getByTestId(`waiter-add-search-${orderId}`).fill("Mutton Kasha (2Pc.)");
      const kashaPickerRow = waiterPage.getByTestId(
        `waiter-picker-item-${orderId}-${muttonKasha2.id}`
      );
      await expect(kashaPickerRow.getByTestId("allergen-status-badge")).toHaveText(
        "Contains: mustard"
      );
      await waiterPage.getByTestId(`waiter-add-submit-${orderId}-${muttonKasha2.id}`).click();
      await expect(waiterPage.getByText("1x Mutton Kasha (2Pc.)", { exact: true })).toBeVisible();

      await waiterPage
        .getByRole("button", { name: "Increase Mutton Biryani (Full)" })
        .click();
      await expect(waiterPage.getByText("3x Mutton Biryani (Full)")).toBeVisible();

      await waiterPage.getByRole("button", { name: "Remove Aloo Biryani" }).click();
      await expect(waiterPage.getByText("Aloo Biryani")).toHaveCount(0);

      // Verify DB parity after waiter edits
      dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders[0].items).toHaveLength(2);
      const dbMuttonItem = dbOrders[0].items.find((i) => i.menuItemId === muttonFull.id)!;
      const dbKashaItem = dbOrders[0].items.find((i) => i.menuItemId === muttonKasha2.id)!;
      expect(dbMuttonItem.quantity).toBe(3);
      expect(dbKashaItem.quantity).toBe(1);
      expect(dbOrders[0].subtotalPaise).toBe(muttonFull.pricePaise * 3 + muttonKasha2.pricePaise);

      // Diner sees the waiter's edits (via realtime or reload)
      await expect(page1.getByText("3x Mutton Biryani (Full)")).toBeVisible();
      await expect(page1.getByText("1x Mutton Kasha (2Pc.)")).toBeVisible();
      await expect(page1.getByText("Aloo Biryani")).toHaveCount(0);

      // 7. Waiter accepts -> Accepted on both screens + kitchen sees it after acceptance
      await waiterPage.getByRole("button", { name: "Accept & Send to Kitchen" }).click();
      await expect(waiterPage.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();
      await expect(page1.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();

      // Kitchen screen now shows the accepted ticket (and has no Add Item control)
      await expect(kitchenPage.getByText("QUEUED", { exact: true })).toBeVisible();
      await expect(kitchenPage.getByText("3x Mutton Biryani (Full)")).toBeVisible();
      await expect(kitchenPage.getByText("1x Mutton Kasha (2Pc.)")).toBeVisible();
      await expect(kitchenPage.getByRole("button", { name: /\+ Add Item/i })).toHaveCount(0);

      dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders[0].status).toBe("Accepted");
      const dbTickets = await getDbKitchenTicketsForOrder(orderId);
      expect(dbTickets).toHaveLength(1);
      expect(dbTickets[0].state).toBe("queued");

      // 8. Non-controller guest cannot submit
      const page2 = await diner2.newPage();
      const guard2 = attachPageErrorGuard(page2);
      await guard2.allowingStatuses([401], async () => {
        await page2.goto("/table/cart");
        await expect(page2.locator(".alert-error")).toBeVisible();
        await expect(page2.getByRole("button", { name: "Send Order to Waiter" })).toHaveCount(0);
        await page2.close();
      });

      const unauthSubmit = await diner2.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: 0, idempotencyKey: "non-controller-attempt" },
      });
      expect(unauthSubmit.status()).toBe(401);

      // Still only 1 order in DB
      expect(await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId)).toHaveLength(1);

      guard1.assertNoUnexpectedErrors();
      guard2.assertNoUnexpectedErrors();
      waiterGuard.assertNoUnexpectedErrors();
      kitchenGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await diner2.close();
      await waiter.close();
      await kitchen.close();
    }
  });
});
