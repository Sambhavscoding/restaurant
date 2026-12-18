import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbMenuItems,
  getDbOpenCartState,
  getDbOrderCountForSession,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

function formatRupees2(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

function cartItemRow(page: import("@playwright/test").Page, itemName: string) {
  return page
    .locator("div")
    .filter({ has: page.locator("strong", { hasText: itemName }) })
    .filter({ has: page.getByRole("button", { name: "+", exact: true }) })
    .last();
}

test.describe("Tap Menu & Cart", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("controller browses menu, manages cart with DB/UI parity, enforces limits, and blocks second guest", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const diner2 = await createRoleContext(browser, "diner", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const page1 = await diner1.newPage();
      const guard1 = attachPageErrorGuard(page1);

      await page1.goto("/table/menu");
      await expect(page1.getByText(`Table ${E2E_FIXTURE.tables.t1.tableNumber}`)).toBeVisible();
      await expect(page1.getByText("Controller", { exact: true })).toBeVisible();

      // 1. Verify seeded menu with correct rupee prices against DB
      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const availableItems = dbMenu.filter((m) => m.isAvailable);
      const soldOutItems = dbMenu.filter((m) => !m.isAvailable);
      expect(soldOutItems.length).toBeGreaterThan(0);

      for (const item of availableItems) {
        const card = page1.locator("article", { hasText: item.nameEn });
        await expect(card).toBeVisible();
        await expect(card.getByText(`₹${(item.pricePaise / 100).toFixed(0)}`, { exact: true })).toBeVisible();
      }

      // 2. Sold-out item (Mutton Rezala) is hidden and not addable
      const soldOutItem = soldOutItems[0];
      await expect(page1.getByText(soldOutItem.nameEn)).toHaveCount(0);
      const soldOutAddRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: soldOutItem.id, quantity: 1, expectedVersion: 0 },
      });
      expect(soldOutAddRes.status()).toBe(409);

      // 3. Veg / Non-Veg markers
      const alooCard = page1.locator("article", { hasText: "Aloo Biryani" });
      await expect(alooCard.locator(".pill-green", { hasText: "veg" })).toBeVisible();
      const muttonFullCard = page1.locator("article", { hasText: "Mutton Biryani (Full)" });
      await expect(muttonFullCard.locator(".pill-danger", { hasText: "Non-Veg" })).toBeVisible();

      // 4. Unverified-allergen items: current UI shows nothing (no "allergen info not confirmed" text)
      expect(dbMenu.every((m) => !m.allergenVerified)).toBe(true);
      await expect(page1.getByText(/allergen info not confirmed/i)).toHaveCount(0);

      // 5. Add Mutton Biryani (Full) twice and Aloo Biryani once
      await muttonFullCard.getByRole("button", { name: "+ Add" }).click();
      await expect(page1.getByRole("link", { name: "Cart (1)" })).toBeVisible();
      await muttonFullCard.getByRole("button", { name: "+ Add" }).click();
      await expect(page1.getByRole("link", { name: "Cart (2)" })).toBeVisible();
      await alooCard.getByRole("button", { name: "+ Add" }).click();
      await expect(page1.getByRole("link", { name: "Cart (3)" })).toBeVisible();

      await page1.getByRole("link", { name: "Cart (3)" }).click();
      await expect(page1).toHaveURL(/\/table\/cart/);

      // 6. Cart totals and GST match DB in paise
      let dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCart.totalQuantity).toBe(3);
      expect(dbCart.subtotalPaise).toBe(39000);
      expect(dbCart.gstRateBps).toBe(500);
      expect(dbCart.estimatedTaxPaise).toBe(1950);
      expect(dbCart.estimatedTotalPaise).toBe(40950);

      await expect(page1.getByText(formatRupees2(dbCart.subtotalPaise))).toBeVisible();
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTaxPaise))).toBeVisible();
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTotalPaise))).toBeVisible();

      // 7. Change and remove quantities
      const alooRow = cartItemRow(page1, "Aloo Biryani");
      await alooRow.getByRole("button", { name: "+" }).click();
      await expect(alooRow.locator("strong.mono", { hasText: "2" })).toBeVisible();

      dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCart.totalQuantity).toBe(4);
      expect(dbCart.subtotalPaise).toBe(46000);
      expect(dbCart.estimatedTaxPaise).toBe(2300);
      expect(dbCart.estimatedTotalPaise).toBe(48300);
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTotalPaise))).toBeVisible();

      // Remove Aloo Biryani by decrementing twice to 0
      await alooRow.getByRole("button", { name: "-" }).click();
      await expect(alooRow.locator("strong.mono", { hasText: "1" })).toBeVisible();
      await alooRow.getByRole("button", { name: "-" }).click();
      await expect(page1.getByText("Aloo Biryani")).toHaveCount(0);

      dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCart.items).toHaveLength(1);
      expect(dbCart.items[0].nameEn).toBe("Mutton Biryani (Full)");
      expect(dbCart.items[0].quantity).toBe(2);

      // 8. Enforce row limit (> 20 on one row)
      const muttonFullItemId = dbCart.items[0].id;
      const setTo20Res = await diner1.request.patch(
        `${API_PATHS.CART_ITEMS}/${muttonFullItemId}`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { quantity: 20, expectedVersion: dbCart.version },
        }
      );
      expect(setTo20Res.ok()).toBe(true);
      await page1.reload();

      const muttonFullRow = cartItemRow(page1, "Mutton Biryani (Full)");
      await expect(muttonFullRow.locator("strong.mono", { hasText: "20" })).toBeVisible();

      await guard1.allowingStatuses([400], async () => {
        await muttonFullRow.getByRole("button", { name: "+" }).click();
        await expect(page1.locator(".alert-error")).toContainText("20");
      });

      dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCart.items[0].quantity).toBe(20);

      // Enforce cart total limit (> 50 total items in cart)
      const muttonHalf = availableItems.find((i) => i.nameEn === "Mutton Biryani (Half)")!;
      const muttonKasha2 = availableItems.find((i) => i.nameEn === "Mutton Kasha (2Pc.)")!;

      const addHalfRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonHalf.id, quantity: 20, expectedVersion: dbCart.version },
      });
      expect(addHalfRes.ok()).toBe(true);
      const afterHalf = await addHalfRes.json();

      const addKashaRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          menuItemId: muttonKasha2.id,
          quantity: 10,
          expectedVersion: afterHalf.cart.version,
        },
      });
      expect(addKashaRes.ok()).toBe(true);

      // 9. Cart survives a reload & verify DB parity at 50 items
      await page1.reload();
      dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCart.totalQuantity).toBe(50);
      await expect(page1.getByText(formatRupees2(dbCart.subtotalPaise))).toBeVisible();
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTaxPaise))).toBeVisible();
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTotalPaise))).toBeVisible();

      const kashaRow = cartItemRow(page1, "Mutton Kasha (2Pc.)");
      await expect(kashaRow.locator("strong.mono", { hasText: "10" })).toBeVisible();

      await guard1.allowingStatuses([400], async () => {
        await kashaRow.getByRole("button", { name: "+" }).click();
        await expect(page1.locator(".alert-error")).toContainText("50");
      });

      const dbCartAfterLimit = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCartAfterLimit.totalQuantity).toBe(50);

      // 10. Second guest at the table (not controller) cannot add or change anything
      const page2 = await diner2.newPage();
      const guard2 = attachPageErrorGuard(page2);

      await guard2.allowingStatuses([401], async () => {
        await page2.goto("/table/menu");
        await expect(page2.locator(".alert-error")).toBeVisible();
        await expect(page2.getByRole("button", { name: "+ Add" })).toHaveCount(0);

        await page2.goto("/table/cart");
        await expect(page2.locator(".alert-error")).toBeVisible();
        await expect(page2.getByRole("button", { name: "Send Order to Waiter" })).toHaveCount(0);
      });

      const unauthAdd = await diner2.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonHalf.id, quantity: 1, expectedVersion: dbCartAfterLimit.version },
      });
      expect(unauthAdd.status()).toBe(401);

      const unauthPatch = await diner2.request.patch(
        `${API_PATHS.CART_ITEMS}/${muttonFullItemId}`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { quantity: 1, expectedVersion: dbCartAfterLimit.version },
        }
      );
      expect(unauthPatch.status()).toBe(401);

      // 11. Do not submit — verify zero orders in DB and cart intact
      expect(await getDbOrderCountForSession(E2E_FIXTURE.tables.t1.sessionId)).toBe(0);
      const finalDbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(finalDbCart.totalQuantity).toBe(50);

      guard1.assertNoUnexpectedErrors();
      guard2.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await diner2.close();
    }
  });
});
