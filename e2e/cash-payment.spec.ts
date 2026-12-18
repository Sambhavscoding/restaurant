import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbBillForSession,
  getDbMenuItems,
  getDbOrdersForSession,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

test.describe("Cash Payment & Post-Payment Rules", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("diner requests bill, waiter resolves, admin verifies cash, bill shows paid, no second/partial payment, and admin cannot cancel after paid", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonFull = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // Submit and accept order (2x Mutton Biryani Full + 1x Aloo Biryani = 39000 + 5% GST 1950 = 40950)
      const add1 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonFull.id, quantity: 2, expectedVersion: 0 },
      });
      expect(add1.ok()).toBe(true);
      const c1 = (await add1.json()).cart;

      const add2 = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: c1.version },
      });
      expect(add2.ok()).toBe(true);
      const c2 = (await add2.json()).cart;

      const subRes = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: c2.version, idempotencyKey: "cash-spec-1" },
      });
      expect(subRes.ok()).toBe(true);
      const orderId = (await subRes.json()).order.id as string;

      const accRes = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(accRes.ok()).toBe(true);

      // 1. Before requesting bill, diner sees running total and Request Bill button (not payment options)
      const dinerPage = await diner1.newPage();
      const dinerGuard = attachPageErrorGuard(dinerPage);
      await dinerPage.goto("/table/orders");

      await expect(dinerPage.getByText("Running Total")).toBeVisible();
      await expect(dinerPage.getByTestId("request-bill-btn")).toBeVisible();
      await expect(dinerPage.getByTestId("pay-cash-btn")).toHaveCount(0);
      await expect(dinerPage.getByTestId("pay-upi-btn")).toHaveCount(0);

      // Diner requests the bill -> reveals Table Bill + Cash/UPI/Card options
      await dinerPage.getByTestId("request-bill-btn").click();
      await expect(dinerPage.getByText("Table Bill")).toBeVisible();
      await expect(dinerPage.getByTestId("pay-cash-btn")).toBeVisible();
      await expect(dinerPage.getByTestId("pay-upi-btn")).toBeVisible();
      await expect(dinerPage.getByTestId("pay-card-btn")).toBeVisible();

      const dbBillBefore = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillBefore).not.toBeNull();
      expect(dbBillBefore!.status).toBe("open");
      expect(dbBillBefore!.billRequestedAt).not.toBeNull();
      expect(dbBillBefore!.cashCollectedAt).toBeNull();
      expect(dbBillBefore!.subtotalPaise).toBe(39000);
      expect(dbBillBefore!.gstRateBps).toBe(500);
      expect(dbBillBefore!.taxPaise).toBe(1950);
      expect(dbBillBefore!.totalPaise).toBe(40950);

      await expect(dinerPage.getByText("2x Mutton Biryani (Full)")).toBeVisible();
      await expect(dinerPage.getByText("1x Aloo Biryani")).toBeVisible();
      await expect(dinerPage.getByTestId("bill-subtotal")).toHaveText(formatInr(dbBillBefore!.subtotalPaise));
      await expect(dinerPage.getByTestId("bill-tax")).toHaveText(formatInr(dbBillBefore!.taxPaise));
      await expect(dinerPage.getByTestId("bill-total")).toHaveText(formatInr(dbBillBefore!.totalPaise));
      await expect(dinerPage.getByText(/GST \(5\.0%/)).toBeVisible();

      // No partial payment option on diner screen
      await expect(dinerPage.getByRole("button", { name: /partial/i })).toHaveCount(0);

      // 2. Diner chooses Cash -> sees "Your waiter will come to collect cash."
      await dinerPage.getByTestId("pay-cash-btn").click();
      await expect(dinerPage.getByTestId("cash-pending-notice")).toContainText(
        "Your waiter will come to collect cash."
      );

      // Admin cannot verify cash before waiter marks it collected (409)
      const prematureVerify = await admin.request.post(
        `${API_PATHS.BILLING_ADMIN}/${dbBillBefore!.id}/pay-cash`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { idempotencyKey: "premature-verify" },
        }
      );
      expect(prematureVerify.status()).toBe(409);

      // 3. Waiter sees Collect Cash and marks Cash Collected, but CANNOT verify cash (403)
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter/orders");

      const collectSection = waiterPage.getByTestId("waiter-collect-cash-section");
      await expect(collectSection).toContainText("Table T1");
      await waiterPage.getByTestId(`waiter-cash-collected-btn-${dbBillBefore!.id}`).click();
      await expect(waiterPage.getByTestId(`waiter-cash-collected-badge-${dbBillBefore!.id}`)).toContainText(
        "Cash collected - awaiting admin verification"
      );

      const dbBillCollected = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillCollected!.cashCollectedAt).not.toBeNull();
      expect(dbBillCollected!.cashCollectedBy).toBeTruthy();

      // Diner sees cash collected status live
      await expect(dinerPage.getByTestId("cash-collected-status")).toContainText(
        "Cash collected - awaiting admin verification"
      );

      const waiterVerifyRes = await waiter.request.post(
        `${API_PATHS.BILLING_ADMIN}/${dbBillBefore!.id}/pay-cash`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { idempotencyKey: "waiter-cannot-verify" },
        }
      );
      expect(waiterVerifyRes.status()).toBe(403);

      // Admin cannot cancel order once cash has been collected (409, database unchanged)
      const cancelAfterCollected = await admin.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/cancel`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { reason: "Cancel after cash collected" },
        }
      );
      expect(cancelAfterCollected.status()).toBe(409);

      // 4. Admin verifies cash payment
      const adminPage = await admin.newPage();
      const adminGuard = attachPageErrorGuard(adminPage);
      await adminPage.goto("/admin/billing");

      await expect(adminPage.getByTestId(`admin-cash-collected-badge-${dbBillBefore!.id}`)).toContainText(
        "Cash collected - awaiting admin verification"
      );
      await adminPage.getByTestId(`admin-verify-cash-${dbBillBefore!.id}`).click();
      await expect(adminPage.locator(".alert-success")).toContainText("Cash payment verified");
      await expect(adminPage.getByText("PAID (CASH)")).toBeVisible();

      // 4. Bill shows PAID (CASH) on diner screen (live via bill.paid) & DB
      await expect(dinerPage.getByText("PAID (CASH)")).toBeVisible();
      const dbBillAfter = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillAfter!.status).toBe("paid");
      expect(dbBillAfter!.paidMethod).toBe("cash");

      // 5. No second payment possible (UI buttons gone + API refuses)
      await expect(dinerPage.getByRole("button", { name: /Pay via/i })).toHaveCount(0);
      await expect(adminPage.getByRole("button", { name: "Verify Cash Payment" })).toHaveCount(0);

      const secondOnlinePay = await diner1.request.post(API_PATHS.PAYMENTS_ONLINE, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          method: "upi",
          amountPaise: dbBillAfter!.totalPaise,
          idempotencyKey: "second-pay-after-cash",
        },
      });
      expect([401, 409]).toContain(secondOnlinePay.status());

      const secondCashVerify = await admin.request.post(
        `${API_PATHS.BILLING_ADMIN}/${dbBillAfter!.id}/pay-cash`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { idempotencyKey: "second-cash-verify" },
        }
      );
      expect(secondCashVerify.status()).toBe(409);

      // 6. Admin cannot cancel an order once bill is paid (409, database unchanged)
      const cancelAfterPaid = await admin.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/cancel`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { reason: "Cancel after cash paid" },
        }
      );
      expect(cancelAfterPaid.status()).toBe(409);

      const dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders).toHaveLength(1);
      expect(dbOrders[0].status).toBe("Accepted");

      dinerGuard.assertNoUnexpectedErrors();
      waiterGuard.assertNoUnexpectedErrors();
      adminGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await waiter.close();
      await admin.close();
    }
  });
});
