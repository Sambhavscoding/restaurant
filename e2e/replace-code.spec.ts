import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import { getDbMenuItems, getDbTableState } from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Replace Table Join Code & Clean Guard", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("waiter replaces 4-digit code, old code refused, new code works, controller handled as designed, code hidden from guests, and mark-clean refused with active order/unpaid bill", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const diner2 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      const oldCode = E2E_FIXTURE.tables.t1.joinCode;
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: oldCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // Create active order & unpaid bill on Table T1
      const addRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);
      const cart = (await addRes.json()).cart;

      const subRes = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey: "replace-code-ord-1" },
      });
      expect(subRes.ok()).toBe(true);
      const orderId = (await subRes.json()).order.id as string;

      const accRes = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(accRes.ok()).toBe(true);

      // 1. Waiter and admin CANNOT mark T1 clean/empty while bill is unpaid / active order exists
      const waiterCleanRefused = await waiter.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/mark-clean`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(waiterCleanRefused.status()).toBe(409);

      const adminCleanRefused = await admin.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/mark-clean`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(adminCleanRefused.status()).toBe(409);

      const stateAfterCleanAttempt = await getDbTableState(E2E_FIXTURE.tables.t1.id);
      expect(stateAfterCleanAttempt!.status).toBe("Occupied");

      // 2. Waiter replaces code (keeping existing controller)
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter");

      const t1Card = waiterPage.locator("article", {
        has: waiterPage.locator("strong", { hasText: /^Table T1$/ }),
      });
      await expect(t1Card).toContainText(`Code: ${oldCode}`);
      await expect(t1Card.getByRole("button", { name: "Mark Clean (Empty)" })).toHaveCount(0);

      await t1Card.getByPlaceholder("Emergency replace reason (e.g. code exposed)").fill("Code exposed");
      await t1Card.getByRole("button", { name: "Replace Code" }).click();
      await expect(waiterPage.locator(".alert-success")).toContainText("Replaced join code for Table T1");

      const stateAfterReplace1 = await getDbTableState(E2E_FIXTURE.tables.t1.id);
      const newCode1 = stateAfterReplace1!.activeJoinCode!;
      expect(newCode1).toMatch(/^\d{4}$/);
      expect(newCode1).not.toBe(oldCode);
      await expect(t1Card).toContainText(`Code: ${newCode1}`);

      // Existing controller stays active when disconnectAllGuests is unchecked
      const diner1CartCheck = await diner1.request.get(API_PATHS.CART_CURRENT);
      expect(diner1CartCheck.ok()).toBe(true);

      // Join code is NEVER exposed in guest API responses or guest pages
      const joinInfoRes = await diner2.request.get(
        `${API_PATHS.GUEST_JOIN_INFO}?table=${E2E_FIXTURE.tables.t1.qrToken}`
      );
      expect(joinInfoRes.ok()).toBe(true);
      expect(await joinInfoRes.text()).not.toContain(newCode1);
      expect(await (await diner1.request.get(API_PATHS.CART_CURRENT)).text()).not.toContain(newCode1);
      expect(await (await diner1.request.get(API_PATHS.ORDERS_GUEST)).text()).not.toContain(newCode1);
      expect(await (await diner1.request.get(API_PATHS.BILLING_GUEST)).text()).not.toContain(newCode1);

      const diner1Page = await diner1.newPage();
      const diner1Guard = attachPageErrorGuard(diner1Page);
      for (const path of ["/table/menu", "/table/cart", "/table/orders"]) {
        await diner1Page.goto(path);
        const bodyText = await diner1Page.locator("body").innerText();
        expect(bodyText).not.toContain(newCode1);
      }

      // Old code is refused for a new guest
      const oldCodeJoin = await diner2.request.post(API_PATHS.GUEST_JOIN, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          qrToken: E2E_FIXTURE.tables.t1.qrToken,
          code: oldCode,
          phone: "+91 98765 43222",
        },
      });
      expect(oldCodeJoin.status()).toBe(401);

      // 3. Waiter replaces code WITH "Revoke current controller" checked -> old controller revoked, new guest joins with new code
      await t1Card.getByPlaceholder("Emergency replace reason (e.g. code exposed)").fill("Handover to new guest");
      await t1Card.getByLabel("Revoke current controller").check();
      await diner1Guard.allowingStatuses([401], async () => {
        await t1Card.getByRole("button", { name: "Replace Code" }).click();
        await expect(waiterPage.locator(".alert-success")).toContainText("Replaced join code for Table T1");
        await expect(diner1Page.getByTestId("guest-session-ended")).toBeVisible();
      });
      await expect(diner1Page.getByTestId("diner-bill-section")).toHaveCount(0);
      await expect(diner1Page.getByText(/Your Table Orders/)).toHaveCount(0);

      const postEndApiRequests: string[] = [];
      const onPostEndRequest = (req: { url: () => string }) => {
        if (req.url().includes("/api/")) {
          postEndApiRequests.push(req.url());
        }
      };
      diner1Page.on("request", onPostEndRequest);
      await diner1Page.waitForTimeout(11000);
      diner1Page.off("request", onPostEndRequest);
      expect(postEndApiRequests).toEqual([]);

      const stateAfterReplace2 = await getDbTableState(E2E_FIXTURE.tables.t1.id);
      const newCode2 = stateAfterReplace2!.activeJoinCode!;
      expect(newCode2).toMatch(/^\d{4}$/);
      expect(newCode2).not.toBe(newCode1);
      await expect(t1Card).toContainText(`Code: ${newCode2}`);

      // Old controller's session is now revoked
      const revokedCartRes = await diner1.request.get(API_PATHS.CART_CURRENT);
      expect(revokedCartRes.status()).toBe(401);

      // Old codes are refused for diner2
      const staleCodeJoin = await diner2.request.post(API_PATHS.GUEST_JOIN, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          qrToken: E2E_FIXTURE.tables.t1.qrToken,
          code: newCode1,
          phone: "+91 98765 43222",
        },
      });
      expect(staleCodeJoin.status()).toBe(401);

      // New code works for diner2 and is not exposed on diner2's guest pages
      const diner2Page = await diner2.newPage();
      const diner2Guard = attachPageErrorGuard(diner2Page);
      await diner2Page.goto(`/join?table=${E2E_FIXTURE.tables.t1.qrToken}`);
      expect(await diner2Page.locator("body").innerText()).not.toContain(newCode2);
      await diner2Page.getByPlaceholder("4829").fill(newCode2);
      await diner2Page.getByPlaceholder("+91 98765 43210").fill("+91 98765 43222");
      await diner2Page.getByRole("button", { name: "Join & Control Table" }).click();
      await expect(diner2Page.getByText("Controller for Table T1")).toBeVisible();
      await diner2Page.getByRole("link", { name: /Browse Menu & Order/i }).click();
      await expect(diner2Page).toHaveURL(/\/table\/menu/);
      expect(await diner2Page.locator("body").innerText()).not.toContain(newCode2);

      const newGuestCart = await diner2.request.get(API_PATHS.CART_CURRENT);
      expect(newGuestCart.ok()).toBe(true);

      waiterGuard.assertNoUnexpectedErrors();
      diner1Guard.assertNoUnexpectedErrors();
      diner2Guard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await diner2.close();
      await waiter.close();
      await admin.close();
    }
  });
});
