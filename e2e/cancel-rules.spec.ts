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

async function submitOrderViaApi(
  dinerContext: import("@playwright/test").BrowserContext,
  menuItemId: string,
  idempotencyKey: string
): Promise<string> {
  const addRes = await dinerContext.request.post(API_PATHS.CART_ITEMS, {
    headers: { "X-Requested-With": "fetch" },
    data: { menuItemId, quantity: 1, expectedVersion: 0 },
  });
  expect(addRes.ok()).toBe(true);
  const cart = (await addRes.json()).cart;

  const subRes = await dinerContext.request.post(API_PATHS.CART_SUBMIT, {
    headers: { "X-Requested-With": "fetch" },
    data: { expectedVersion: cart.version, idempotencyKey },
  });
  expect(subRes.ok()).toBe(true);
  return (await subRes.json()).order.id as string;
}

test.describe("Cancel Rules", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("enforces admin-only pre-prep cancel with required reason, blocks after prep & on pending payment, and hides/refuses for diner/waiter/kitchen", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const dinerT2 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const kitchen = await createRoleContext(browser, "kitchen", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonFull = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // Order 1 on T1: Accepted (pre-preparation)
      const order1Id = await submitOrderViaApi(diner1, muttonFull.id, "cancel-spec-1");
      const acc1 = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${order1Id}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(acc1.ok()).toBe(true);

      const dinerPage = await diner1.newPage();
      const dinerGuard = attachPageErrorGuard(dinerPage);
      await dinerPage.goto("/table/orders");

      // 1. No cancel option for the diner (UI & API)
      await expect(dinerPage.getByRole("button", { name: /cancel/i })).toHaveCount(0);
      const dinerCancelRes = await diner1.request.post(
        `${API_PATHS.ORDERS_GUEST}/${order1Id}/cancel`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { reason: "Diner trying to cancel" },
        }
      );
      expect(dinerCancelRes.status()).toBe(401);

      // 2. Waiter and kitchen cannot cancel (control hidden and API refuses)
      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter/orders");
      await expect(waiterPage.getByRole("button", { name: /cancel/i })).toHaveCount(0);

      const kitchenPage = await kitchen.newPage();
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      await kitchenPage.goto("/kitchen");
      await expect(kitchenPage.getByRole("button", { name: /cancel order/i })).toHaveCount(0);

      const waiterCancelRes = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${order1Id}/cancel`,
        { headers: { "X-Requested-With": "fetch" }, data: { reason: "Waiter cancel" } }
      );
      expect(waiterCancelRes.status()).toBe(403);

      const kitchenCancelRes = await kitchen.request.post(
        `${API_PATHS.ORDERS_GUEST}/${order1Id}/cancel`,
        { headers: { "X-Requested-With": "fetch" }, data: { reason: "Kitchen cancel" } }
      );
      expect(kitchenCancelRes.status()).toBe(403);

      // 3. Admin cancels before preparation with a REQUIRED reason
      const adminPage = await admin.newPage();
      const adminGuard = attachPageErrorGuard(adminPage);
      await adminPage.goto("/admin/billing");

      const order1AdminRow = adminPage
        .locator("div")
        .filter({ hasText: `Order #${order1Id.slice(0, 8)}` })
        .filter({ has: adminPage.getByRole("button", { name: "Cancel Order (Admin)" }) })
        .last();

      // Empty reason is refused (400)
      await adminGuard.allowingStatuses([400], async () => {
        await order1AdminRow.getByRole("button", { name: "Cancel Order (Admin)" }).click();
        await expect(adminPage.locator(".alert-error")).toContainText("reason");
      });
      let dbOrdersT1 = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrdersT1[0].status).toBe("Accepted");

      // Valid reason cancels the order
      await order1AdminRow
        .getByPlaceholder("Cancellation reason (required)")
        .fill("Customer changed mind");
      await order1AdminRow.getByRole("button", { name: "Cancel Order (Admin)" }).click();
      await expect(adminPage.locator(".alert-success")).toContainText(
        `Order #${order1Id.slice(0, 8)} cancelled.`
      );

      dbOrdersT1 = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrdersT1[0].status).toBe("Cancelled");

      // Kitchen sees CANCELLED BY ADMIN and acknowledges to remove from queue
      await expect(kitchenPage.getByText(/CANCELLED BY ADMIN/i)).toBeVisible();
      await kitchenPage.getByRole("button", { name: "Acknowledge Cancel" }).click();
      await expect(kitchenPage.getByText("No active kitchen tickets.")).toBeVisible();
      expect(await getDbKitchenTicketsForOrder(order1Id)).toHaveLength(0);

      // Diner is informed once (1 Cancelled pill on /table/orders)
      await expect(dinerPage.locator(".pill", { hasText: /^Cancelled$/ })).toHaveCount(1);

      // 4. Admin cancel after preparation starts is refused with a clear message
      const order2Id = await submitOrderViaApi(diner1, alooBiryani.id, "cancel-spec-2");
      expect(
        (
          await waiter.request.post(`${API_PATHS.ORDERS_GUEST}/${order2Id}/accept`, {
            headers: { "X-Requested-With": "fetch" },
          })
        ).ok()
      ).toBe(true);
      expect(
        (
          await kitchen.request.post(`${API_PATHS.KITCHEN_TICKETS}/${order2Id}/start`, {
            headers: { "X-Requested-With": "fetch" },
          })
        ).ok()
      ).toBe(true);

      await adminPage.reload();
      const order2AdminRow = adminPage
        .locator("div")
        .filter({ hasText: `Order #${order2Id.slice(0, 8)}` })
        .filter({ has: adminPage.getByRole("button", { name: "Cancel Order (Admin)" }) })
        .last();

      await order2AdminRow
        .getByPlaceholder("Cancellation reason (required)")
        .fill("Too late");
      await adminGuard.allowingStatuses([409], async () => {
        await order2AdminRow.getByRole("button", { name: "Cancel Order (Admin)" }).click();
        await expect(adminPage.locator(".alert-error")).toContainText(
          "preparation already started"
        );
      });
      dbOrdersT1 = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrdersT1.find((o) => o.id === order2Id)?.status).toBe("Preparing");

      // 5. Cancel is refused when a pending payment exists (on T2)
      await joinTableAsController(dinerT2, {
        qrToken: E2E_FIXTURE.tables.t2.qrToken,
        joinCode: E2E_FIXTURE.tables.t2.joinCode,
        phone: "+91 98765 43211",
      });
      const orderT2Id = await submitOrderViaApi(dinerT2, muttonFull.id, "cancel-spec-t2");
      expect(
        (
          await waiter.request.post(`${API_PATHS.ORDERS_GUEST}/${orderT2Id}/accept`, {
            headers: { "X-Requested-With": "fetch" },
          })
        ).ok()
      ).toBe(true);
      const billRes = await dinerT2.request.get(API_PATHS.BILLING_GUEST);
      expect(billRes.ok()).toBe(true);
      const bill = (await billRes.json()).bill;

      const payRes = await dinerT2.request.post(API_PATHS.PAYMENTS_ONLINE, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          method: "upi",
          amountPaise: bill.totalPaise,
          idempotencyKey: "cancel-pending-pay-1",
        },
      });
      expect(payRes.ok()).toBe(true);

      await adminPage.reload();
      const orderT2AdminRow = adminPage
        .locator("div")
        .filter({ hasText: `Order #${orderT2Id.slice(0, 8)}` })
        .filter({ has: adminPage.getByRole("button", { name: "Cancel Order (Admin)" }) })
        .last();

      await orderT2AdminRow
        .getByPlaceholder("Cancellation reason (required)")
        .fill("Payment pending test");
      await adminGuard.allowingStatuses([409], async () => {
        await orderT2AdminRow.getByRole("button", { name: "Cancel Order (Admin)" }).click();
        await expect(adminPage.locator(".alert-error")).toContainText("pending payment exists");
      });

      const dbOrdersT2 = await getDbOrdersForSession(E2E_FIXTURE.tables.t2.sessionId);
      expect(dbOrdersT2[0].status).toBe("Accepted");

      dinerGuard.assertNoUnexpectedErrors();
      waiterGuard.assertNoUnexpectedErrors();
      kitchenGuard.assertNoUnexpectedErrors();
      adminGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await dinerT2.close();
      await waiter.close();
      await kitchen.close();
      await admin.close();
    }
  });
});
