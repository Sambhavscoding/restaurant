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
        const card = page1.getByTestId(`menu-item-${item.id}`);
        await expect(card).toBeVisible();
        await expect(
          card.getByText(`₹${(item.pricePaise / 100).toFixed(0)}`, { exact: true })
        ).toBeVisible();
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
      const alooItem = availableItems.find((i) => i.nameEn === "Aloo Biryani")!;
      const muttonFullItem = availableItems.find((i) => i.nameEn === "Mutton Biryani (Full)")!;
      const muttonHalfItem = availableItems.find((i) => i.nameEn === "Mutton Biryani (Half)")!;
      const muttonKasha2Item = availableItems.find((i) => i.nameEn === "Mutton Kasha (2Pc.)")!;

      const alooCard = page1.getByTestId(`menu-item-${alooItem.id}`);
      await expect(alooCard.locator(".pill-green", { hasText: "veg" })).toBeVisible();
      const muttonFullCard = page1.getByTestId(`menu-item-${muttonFullItem.id}`);
      await expect(muttonFullCard.locator(".pill-danger", { hasText: "Non-Veg" })).toBeVisible();

      // 4. Allergen status badges & unverified-tag hiding
      // 4a. Unverified dish (has "dairy" in DB, allergen_verified=false)
      expect(muttonFullItem.allergenVerified).toBe(false);
      expect(muttonFullItem.allergenTags).toEqual(["dairy"]);
      const unverifiedBadge = muttonFullCard.getByTestId("allergen-status-badge");
      await expect(unverifiedBadge).toHaveText("Allergen info not confirmed - ask staff");
      await expect(unverifiedBadge).toHaveAttribute(
        "aria-label",
        "Allergen status: Allergen info not confirmed - ask staff"
      );
      await expect(muttonFullCard.getByText(/dairy/i)).toHaveCount(0);

      // Verify API never leaks unverified allergen tags
      const publicMenuRes = await diner1.request.get(
        `${API_PATHS.MENU_PUBLIC}?restaurantId=${encodeURIComponent(E2E_FIXTURE.restaurantId)}`
      );
      expect(publicMenuRes.ok()).toBe(true);
      const publicMenuJson = await publicMenuRes.json();
      const publicMuttonFull = publicMenuJson.items.find(
        (i: { id: string }) => i.id === muttonFullItem.id
      );
      expect(publicMuttonFull.allergenVerified).toBe(false);
      expect(publicMuttonFull.verifiedAllergenTags).toEqual([]);

      // 4b. Verified dish with no tags (Aloo Biryani)
      expect(alooItem.allergenVerified).toBe(true);
      expect(alooItem.allergenTags).toEqual([]);
      const verifiedNoneBadge = alooCard.getByTestId("allergen-status-badge");
      await expect(verifiedNoneBadge).toHaveText("No listed allergens");
      await expect(verifiedNoneBadge).toHaveAttribute(
        "aria-label",
        "Allergen status: No listed allergens"
      );

      // 4c. Verified dish with tags (Mutton Kasha 2Pc.)
      expect(muttonKasha2Item.allergenVerified).toBe(true);
      expect(muttonKasha2Item.allergenTags).toEqual(["mustard"]);
      const kashaCard = page1.getByTestId(`menu-item-${muttonKasha2Item.id}`);
      const verifiedTagsBadge = kashaCard.getByTestId("allergen-status-badge");
      await expect(verifiedTagsBadge).toHaveText("Contains: mustard");
      await expect(verifiedTagsBadge).toHaveAttribute(
        "aria-label",
        "Allergen status: Contains: mustard"
      );

      // 5. Add Mutton Biryani (Full) twice and Aloo Biryani once
      await page1.getByTestId(`menu-add-${muttonFullItem.id}`).click();
      await expect(page1.getByRole("button", { name: "Open cart sheet" })).toContainText("1 item in cart");
      await page1
        .getByTestId(`menu-stepper-${muttonFullItem.id}`)
        .getByRole("button", { name: `Add one more ${muttonFullItem.nameEn}` })
        .click();
      await expect(page1.getByRole("button", { name: "Open cart sheet" })).toContainText("2 items in cart");
      await page1.getByTestId(`menu-add-${alooItem.id}`).click();
      await expect(page1.getByRole("button", { name: "Open cart sheet" })).toContainText("3 items in cart");

      await page1.getByRole("navigation", { name: "Guest Navigation" }).getByRole("link", { name: "Cart" }).click();
      await expect(page1).toHaveURL(/\/table\/cart/);

      // Cart items also show allergen status badges and never expose unverified tags
      const muttonCartRow = page1.getByTestId(`cart-item-${muttonFullItem.id}`);
      await expect(muttonCartRow.getByTestId("allergen-status-badge")).toHaveText(
        "Allergen info not confirmed - ask staff"
      );
      await expect(muttonCartRow.getByText(/dairy/i)).toHaveCount(0);

      const alooRow = page1.getByTestId(`cart-item-${alooItem.id}`);
      await expect(alooRow.getByTestId("allergen-status-badge")).toHaveText(
        "No listed allergens"
      );

      // 6. Cart totals and GST match DB in paise
      let dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      await expect
        .poll(async () => {
          dbCart = await getDbOpenCartState(
            E2E_FIXTURE.restaurantId,
            E2E_FIXTURE.tables.t1.sessionId
          );
          return dbCart.totalQuantity;
        })
        .toBe(3);
      expect(dbCart.totalQuantity).toBe(3);
      expect(dbCart.subtotalPaise).toBe(39000);
      expect(dbCart.gstRateBps).toBe(500);
      expect(dbCart.estimatedTaxPaise).toBe(1950);
      expect(dbCart.estimatedTotalPaise).toBe(40950);

      await expect(page1.getByText(formatRupees2(dbCart.subtotalPaise))).toBeVisible();
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTaxPaise))).toBeVisible();
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTotalPaise))).toBeVisible();

      // 7. Change and remove quantities
      await page1.getByTestId(`cart-inc-${alooItem.id}`).click();
      await expect(page1.getByTestId(`cart-qty-${alooItem.id}`)).toHaveText("2");

      await expect
        .poll(async () => {
          dbCart = await getDbOpenCartState(
            E2E_FIXTURE.restaurantId,
            E2E_FIXTURE.tables.t1.sessionId
          );
          return dbCart.totalQuantity;
        })
        .toBe(4);
      expect(dbCart.totalQuantity).toBe(4);
      expect(dbCart.subtotalPaise).toBe(46000);
      expect(dbCart.estimatedTaxPaise).toBe(2300);
      expect(dbCart.estimatedTotalPaise).toBe(48300);
      await expect(page1.getByText(formatRupees2(dbCart.estimatedTotalPaise))).toBeVisible();

      // Remove Aloo Biryani by decrementing twice to 0
      await page1.getByTestId(`cart-dec-${alooItem.id}`).click();
      await expect(page1.getByTestId(`cart-qty-${alooItem.id}`)).toHaveText("1");
      await page1.getByTestId(`cart-dec-${alooItem.id}`).click();
      await expect(page1.getByTestId(`cart-item-${alooItem.id}`)).toHaveCount(0);

      await expect
        .poll(async () => {
          dbCart = await getDbOpenCartState(
            E2E_FIXTURE.restaurantId,
            E2E_FIXTURE.tables.t1.sessionId
          );
          return dbCart.items.length;
        })
        .toBe(1);
      expect(dbCart.items).toHaveLength(1);
      expect(dbCart.items[0].nameEn).toBe("Mutton Biryani (Full)");
      expect(dbCart.items[0].quantity).toBe(2);

      // 8. Enforce row limit (> 20 on one row)
      const muttonFullCartItemId = dbCart.items[0].id;
      const setTo20Res = await diner1.request.patch(
        `${API_PATHS.CART_ITEMS}/${muttonFullCartItemId}`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { quantity: 20, expectedVersion: dbCart.version },
        }
      );
      expect(setTo20Res.ok()).toBe(true);
      await page1.reload();

      await expect(page1.getByTestId(`cart-qty-${muttonFullItem.id}`)).toHaveText("20");

      await guard1.allowingStatuses([400], async () => {
        await page1.getByTestId(`cart-inc-${muttonFullItem.id}`).click();
        await expect(page1.locator(".alert-error")).toContainText("20");
      });

      dbCart = await getDbOpenCartState(
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.sessionId
      );
      expect(dbCart.items[0].quantity).toBe(20);

      // Enforce cart total limit (> 50 total items in cart)
      const addHalfRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonHalfItem.id, quantity: 20, expectedVersion: dbCart.version },
      });
      expect(addHalfRes.ok()).toBe(true);
      const afterHalf = await addHalfRes.json();

      const addKashaRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          menuItemId: muttonKasha2Item.id,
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

      await expect(page1.getByTestId(`cart-qty-${muttonKasha2Item.id}`)).toHaveText("10");

      await guard1.allowingStatuses([400], async () => {
        await page1.getByTestId(`cart-inc-${muttonKasha2Item.id}`).click();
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
        data: {
          menuItemId: muttonHalfItem.id,
          quantity: 1,
          expectedVersion: dbCartAfterLimit.version,
        },
      });
      expect(unauthAdd.status()).toBe(401);

      const unauthPatch = await diner2.request.patch(
        `${API_PATHS.CART_ITEMS}/${muttonFullCartItemId}`,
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
