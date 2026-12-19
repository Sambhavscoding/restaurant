import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbBillForSession,
  getDbMenuItems,
  getDbTableState,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Table Close & Reopen", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("after paid bill, waiter marks table clean/empty, old controller session fails, new guest joins with new code, old guest is refused", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const diner2 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // Create, accept, and pay bill via cash
      const addRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);
      const cart = (await addRes.json()).cart;

      const subRes = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey: "table-close-ord-1" },
      });
      expect(subRes.ok()).toBe(true);
      const orderId = (await subRes.json()).order.id as string;

      const accRes = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(accRes.ok()).toBe(true);

      const reqBillRes = await diner1.request.post(API_PATHS.BILLING_REQUEST, {
        headers: { "X-Requested-With": "fetch" },
        data: {},
      });
      expect(reqBillRes.ok()).toBe(true);

      const cashIntentRes = await diner1.request.post(API_PATHS.PAYMENTS_CASH_INTENT, {
        headers: { "X-Requested-With": "fetch" },
        data: { idempotencyKey: "table-close-cash-intent" },
      });
      expect(cashIntentRes.ok()).toBe(true);

      const dbBill = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBill).not.toBeNull();

      const collectedRes = await waiter.request.post(
        `${API_PATHS.PAYMENTS_CASH_COLLECTED}/${dbBill!.id}/cash-collected`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(collectedRes.ok()).toBe(true);

      const verifyRes = await admin.request.post(
        `${API_PATHS.BILLING_ADMIN}/${dbBill!.id}/pay-cash`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { idempotencyKey: "table-close-cash-verify" },
        }
      );
      expect(verifyRes.ok()).toBe(true);

      // Verify DB: bill paid, old session closed, table Needs cleaning
      const paidTableState = await getDbTableState(E2E_FIXTURE.tables.t1.id);
      expect(paidTableState!.status).toBe("Needs cleaning");
      expect(paidTableState!.activeSessionId).toBeNull();
      expect(paidTableState!.closedSessionCount).toBe(1);

      // 1. Old controller's session no longer works
      const oldSessionCart = await diner1.request.get(API_PATHS.CART_CURRENT);
      expect(oldSessionCart.status()).toBe(401);

      // 2. Waiter marks table clean / empty on the table board
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter");

      const t1Card = waiterPage.locator("article", {
        has: waiterPage.locator("strong", { hasText: /^Table T1$/ }),
      });
      await expect(t1Card).toContainText("Needs cleaning");
      await t1Card.getByRole("button", { name: "Mark Clean (Empty)" }).click();

      await expect(waiterPage.locator(".alert-success")).toContainText("Table T1 marked Empty");
      await expect(t1Card).toContainText("Empty");
      await expect(t1Card.getByRole("button", { name: "Seat Guests (Open Session)" })).toBeVisible();

      const emptyTableState = await getDbTableState(E2E_FIXTURE.tables.t1.id);
      expect(emptyTableState!.status).toBe("Empty");
      expect(emptyTableState!.activeSessionId).toBeNull();

      // 3. Waiter opens a new session with a new join code
      await t1Card.getByRole("button", { name: "Seat Guests (Open Session)" }).click();
      await expect(waiterPage.locator(".alert-success")).toContainText("Opened session for Table T1");
      await expect(t1Card).toContainText("Occupied");

      const reopenedState = await getDbTableState(E2E_FIXTURE.tables.t1.id);
      expect(reopenedState!.status).toBe("Occupied");
      expect(reopenedState!.activeSessionId).toBeTruthy();
      expect(reopenedState!.activeSessionId).not.toBe(E2E_FIXTURE.tables.t1.sessionId);
      expect(reopenedState!.activeJoinCode).toMatch(/^\d{4}$/);

      // 4. New guest joins with the new code
      const diner2Page = await diner2.newPage();
      const diner2Guard = attachPageErrorGuard(diner2Page);
      await diner2Page.goto(`/join?table=${E2E_FIXTURE.tables.t1.qrToken}`);
      await diner2Page.getByPlaceholder("4829").fill(reopenedState!.activeJoinCode!);
      await diner2Page.getByPlaceholder("+91 98765 43210").fill("+91 98765 43222");
      await diner2Page.getByRole("button", { name: "Join & Control Table" }).click();
      await expect(diner2Page.getByText("Controller for Table T1")).toBeVisible();
      await diner2Page.getByRole("link", { name: /Browse Menu & Order/i }).click();
      await expect(diner2Page).toHaveURL(/\/table\/menu/);

      const newCartRes = await diner2.request.get(API_PATHS.CART_CURRENT);
      expect(newCartRes.ok()).toBe(true);

      // 5. Old guest is refused: old session cookie fails, old code fails (if changed), and joining active table as second guest is refused
      const oldSessionOrders = await diner1.request.get(API_PATHS.ORDERS_GUEST);
      expect(oldSessionOrders.status()).toBe(401);

      if (reopenedState!.activeJoinCode !== E2E_FIXTURE.tables.t1.joinCode) {
        const oldCodeJoin = await diner1.request.post(API_PATHS.GUEST_JOIN, {
          headers: { "X-Requested-With": "fetch" },
          data: {
            qrToken: E2E_FIXTURE.tables.t1.qrToken,
            code: E2E_FIXTURE.tables.t1.joinCode,
            phone: "+91 98765 43210",
          },
        });
        expect([401, 403]).toContain(oldCodeJoin.status());
      }

      const secondGuestJoin = await diner1.request.post(API_PATHS.GUEST_JOIN, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          qrToken: E2E_FIXTURE.tables.t1.qrToken,
          code: reopenedState!.activeJoinCode!,
          phone: "+91 98765 43210",
        },
      });
      expect(secondGuestJoin.status()).toBe(409);

      waiterGuard.assertNoUnexpectedErrors();
      diner2Guard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await diner2.close();
      await waiter.close();
      await admin.close();
    }
  });
});
