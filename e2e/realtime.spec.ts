import { test, expect } from "@playwright/test";
import WebSocket from "ws";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import { getDbBillForSession, getDbMenuItems, getDbOrdersForSession } from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

const E2E_WS_URL = "ws://127.0.0.1:4010/ws";

function authenticateWs(ticket: string, origin: string): Promise<{ type: string; message?: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(E2E_WS_URL, { headers: { Origin: origin } });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("WebSocket auth timed out"));
    }, 5000);

    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "auth", ticket }));
    });
    ws.on("message", (raw) => {
      clearTimeout(timer);
      const msg = JSON.parse(raw.toString()) as { type: string; message?: string };
      ws.close();
      resolve(msg);
    });
    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test.describe("Realtime Multi-Role Sync, Offline Resync & WS Ticket Reuse", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("4 contexts sync live without refresh, diner offline banner & resync work, and reused WS ticket is refused", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const kitchen = await createRoleContext(browser, "kitchen", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      const addRes = await diner1.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: alooBiryani.id, quantity: 1, expectedVersion: 0 },
      });
      expect(addRes.ok()).toBe(true);
      const cart = (await addRes.json()).cart;

      // Open all 4 role pages and wait for initial load (WebSockets connected)
      const dinerPage = await diner1.newPage();
      const waiterPage = await waiter.newPage();
      const kitchenPage = await kitchen.newPage();
      const adminPage = await admin.newPage();

      const dinerGuard = attachPageErrorGuard(dinerPage);
      const waiterGuard = attachPageErrorGuard(waiterPage);
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      const adminGuard = attachPageErrorGuard(adminPage);

      await Promise.all([
        dinerPage.goto("/table/orders"),
        waiterPage.goto("/waiter/orders"),
        kitchenPage.goto("/kitchen"),
        adminPage.goto("/admin/billing"),
      ]);

      // Give WS auth handshake a moment to settle (ConnectionStatusBanner disappears once connected)
      await expect(dinerPage.getByText(/Connecting to live updates|Live updates disconnected/)).toHaveCount(0);
      await expect(waiterPage.getByText(/Connecting to live updates|Live updates disconnected/)).toHaveCount(0);
      await expect(kitchenPage.getByText(/Connecting to live updates|Live updates disconnected/)).toHaveCount(0);
      await expect(adminPage.getByText(/Connecting to live updates|Live updates disconnected/)).toHaveCount(0);

      // 1. Diner submits order -> Waiter and Diner screens update live without refresh
      const tSubmitStart = Date.now();
      const subRes = await diner1.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart.version, idempotencyKey: "realtime-ord-1" },
      });
      expect(subRes.ok()).toBe(true);
      const orderId = (await subRes.json()).order.id as string;
      const shortId = orderId.slice(0, 8);

      await expect(waiterPage.getByText(`#${shortId}`)).toBeVisible();
      const submitToWaiterMs = Date.now() - tSubmitStart;
      await expect(dinerPage.getByText(`Order #${shortId}`)).toBeVisible();
      const submitToDinerMs = Date.now() - tSubmitStart;
      console.log(`[realtime-latency] submit->waiter=${submitToWaiterMs}ms submit->diner=${submitToDinerMs}ms`);

      // 2. Waiter accepts -> Kitchen and Diner see Accepted live without refresh
      const tAcceptStart = Date.now();
      await waiterPage.getByRole("button", { name: "Accept" }).click();

      const ticketCard = kitchenPage.locator("article", { hasText: "Table T1" });
      await expect(ticketCard.getByText("QUEUED", { exact: true })).toBeVisible();
      const acceptToKitchenMs = Date.now() - tAcceptStart;
      await expect(dinerPage.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();
      const acceptToDinerMs = Date.now() - tAcceptStart;
      console.log(`[realtime-latency] accept->kitchen=${acceptToKitchenMs}ms accept->diner=${acceptToDinerMs}ms`);

      // Also verify admin screen can see the bill on refresh/event and DB matches
      const dbOrdersAfterAccept = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbOrdersAfterAccept[0].status).toBe("Accepted");
      const dbBillAfterAccept = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillAfterAccept).not.toBeNull();

      // Admin sees live bill.updated when diner requests bill without refreshing
      const tBillReqStart = Date.now();
      await dinerPage.getByTestId("request-bill-btn").click();
      await expect(adminPage.getByText("Table T1").first()).toBeVisible();
      const billReqToAdminMs = Date.now() - tBillReqStart;
      console.log(`[realtime-latency] request-bill->admin=${billReqToAdminMs}ms`);

      // 3. Simulate diner going offline -> reconnect banner appears; kitchen starts preparing -> diner resyncs when back online
      await dinerGuard.allowingOffline(async () => {
        await diner1.setOffline(true);
        await dinerPage.evaluate(() => window.dispatchEvent(new Event("offline")));

        await expect(
          dinerPage.getByText("Live updates disconnected. Reconnecting automatically (polling every 10s)…")
        ).toBeVisible();

        // While diner is offline, kitchen starts preparing
        await kitchenPage.getByRole("button", { name: "Start Preparing" }).click();
        await expect(ticketCard.getByText("PREPARING", { exact: true })).toBeVisible();

        const dbOrdersPreparing = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
        expect(dbOrdersPreparing[0].status).toBe("Preparing");

        // Restore diner online -> reconnect banner clears and order resyncs to Preparing without reload
        await diner1.setOffline(false);
        await dinerPage.evaluate(() => window.dispatchEvent(new Event("online")));

        await expect(
          dinerPage.getByText(/Connecting to live updates|Live updates disconnected/)
        ).toHaveCount(0);
        await expect(dinerPage.locator(".pill", { hasText: /^Preparing$/ })).toBeVisible();
      });

      // 4. Reused WebSocket ticket is refused
      const ticketRes = await waiter.request.post(API_PATHS.WS_TICKETS, {
        headers: { "X-Requested-With": "fetch" },
      });
      expect(ticketRes.status()).toBe(201);
      const { ticket } = (await ticketRes.json()) as { ticket: string };

      const origin = baseURL ?? "http://localhost:3010";
      const firstAuth = await authenticateWs(ticket, origin);
      expect(firstAuth.type).toBe("auth_ok");

      const reusedAuth = await authenticateWs(ticket, origin);
      expect(reusedAuth.type).toBe("auth_error");

      waiterGuard.assertNoUnexpectedErrors();
      kitchenGuard.assertNoUnexpectedErrors();
      adminGuard.assertNoUnexpectedErrors();
      // dinerPage intentionally went offline during step 3; verify no pageerror/unhandled errors occurred before/after
      dinerGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await waiter.close();
      await kitchen.close();
      await admin.close();
    }
  });
});
