import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import { getDbMenuItems, getDbOrdersForSession } from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Kitchen Flow & Role/Status Enforcement", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("Accepted -> Preparing -> Ready -> Served with timers, no backward transitions, and role isolation", async ({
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

      // Create & submit order via API, then accept as waiter
      const addRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonFull.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);
      const cart = (await addRes.json()).cart;

      const subRes = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey: "kitchen-flow-1" },
      });
      expect(subRes.ok()).toBe(true);
      const orderId = (await subRes.json()).order.id as string;

      const accRes = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(accRes.ok()).toBe(true);

      const dinerPage = await diner1.newPage();
      const dinerGuard = attachPageErrorGuard(dinerPage);
      await dinerPage.goto("/table/orders");

      const waiterPage = await waiter.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/waiter/orders");

      const kitchenPage = await kitchen.newPage();
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      await kitchenPage.goto("/kitchen");

      // 1. Kitchen shows the accepted order (QUEUED) with timestamp
      const ticketCard = kitchenPage.locator("article", { hasText: "Table T1" });
      await expect(ticketCard.getByText("QUEUED", { exact: true })).toBeVisible();
      await expect(ticketCard.locator(".mono.meta")).toBeVisible();

      // Kitchen cannot mark Served; Waiter cannot mark Ready
      await expect(kitchenPage.getByRole("button", { name: "Mark Served" })).toHaveCount(0);
      await expect(waiterPage.getByRole("button", { name: "Mark Ready" })).toHaveCount(0);

      // 2. Start Preparing -> kitchen shows countdown, diner sees Preparing + preparation timer
      await ticketCard.getByRole("button", { name: "Start Preparing" }).click();
      await expect(ticketCard.getByText("PREPARING", { exact: true })).toBeVisible();
      await expect(ticketCard.getByText(/Due in \d+m \d{2}s|OVERDUE/)).toBeVisible();

      await expect(dinerPage.locator(".pill", { hasText: /^Preparing$/ })).toBeVisible();
      await expect(dinerPage.getByTestId(`diner-prep-timer-${orderId}`)).toHaveText(
        /Est\. \d+m \d{2}s|Ready soon/
      );

      let dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders[0].status).toBe("Preparing");

      // Status cannot go backwards (Preparing -> Accepted refused)
      const backToAccepted = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(backToAccepted.status()).toBe(409);

      // Kitchen role cannot mark Served (403)
      const kitchenServe = await kitchen.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/served`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(kitchenServe.status()).toBe(403);

      // 3. Mark Ready -> waiter sees Ready status
      await ticketCard.getByRole("button", { name: "Mark Ready" }).click();
      await expect(ticketCard.getByText("READY", { exact: true })).toBeVisible();

      await expect(waiterPage.locator(".pill", { hasText: /^Ready$/ })).toBeVisible();
      await expect(waiterPage.getByTestId(`waiter-mark-served-${orderId}`)).toBeVisible();

      dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders[0].status).toBe("Ready");

      // Status cannot go backwards (Ready -> Preparing refused)
      const backToPreparing = await kitchen.request.post(
        `${API_PATHS.KITCHEN_TICKETS}/${orderId}/start`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(backToPreparing.status()).toBe(409);

      // Waiter role cannot mark Ready (403)
      const waiterReady = await waiter.request.post(
        `${API_PATHS.KITCHEN_TICKETS}/${orderId}/ready`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(waiterReady.status()).toBe(403);

      // 4. Waiter marks Served -> diner sees Served, DB is Served
      await waiterPage.getByTestId(`waiter-mark-served-${orderId}`).click();
      await expect(waiterPage.locator(".pill", { hasText: /^Served$/ })).toBeVisible();
      await expect(dinerPage.locator(".pill", { hasText: /^Served$/ })).toBeVisible();

      dbOrders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrders[0].status).toBe("Served");

      // Status cannot go backwards from Served (Served -> Ready or Preparing refused)
      const servedToReady = await kitchen.request.post(
        `${API_PATHS.KITCHEN_TICKETS}/${orderId}/ready`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(servedToReady.status()).toBe(409);

      const servedToStart = await kitchen.request.post(
        `${API_PATHS.KITCHEN_TICKETS}/${orderId}/start`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(servedToStart.status()).toBe(409);

      dinerGuard.assertNoUnexpectedErrors();
      waiterGuard.assertNoUnexpectedErrors();
      kitchenGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await waiter.close();
      await kitchen.close();
    }
  });
});
