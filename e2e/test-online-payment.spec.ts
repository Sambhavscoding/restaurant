import crypto from "node:crypto";
import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbBillForSession,
  getDbMenuItems,
  getDbPaymentAttemptsForBill,
} from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

const TEST_SIMULATOR_WEBHOOK_SECRET = "test-only-payment-webhook-secret";

function signSimulatorWebhook(rawBody: string): string {
  return crypto
    .createHmac("sha256", TEST_SIMULATOR_WEBHOOK_SECRET)
    .update(rawBody)
    .digest("hex");
}

test.describe("Test-Only Online Payment Simulator", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("UPI/card stays pending until simulator confirmation, no manual mark-paid, failed/expired allow retry, and repeated confirmation does not double-pay", async ({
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
        data: { expectedVersion: c2.version, idempotencyKey: "online-spec-1" },
      });
      expect(subRes.ok()).toBe(true);
      const orderId = (await subRes.json()).order.id as string;

      const accRes = await waiter.request.post(
        `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(accRes.ok()).toBe(true);

      // 1. Diner requests bill and chooses UPI test payment -> stays pending
      const dinerPage = await diner1.newPage();
      const dinerGuard = attachPageErrorGuard(dinerPage);
      await dinerPage.goto("/table/orders");

      await dinerPage.getByTestId("request-bill-btn").click();
      await expect(dinerPage.getByTestId("pay-upi-btn")).toBeVisible();
      await expect(dinerPage.getByTestId("pay-card-btn")).toBeVisible();

      await dinerPage.getByTestId("pay-upi-btn").click();
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAYMENT PENDING");
      await expect(dinerPage.getByTestId("online-pending-notice")).toBeVisible();
      await expect(dinerPage.getByTestId("pay-upi-btn")).toHaveCount(0);
      await expect(dinerPage.getByTestId("pay-card-btn")).toHaveCount(0);

      const dbBill1 = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBill1).not.toBeNull();
      expect(dbBill1!.status).toBe("open");
      expect(dbBill1!.paidMethod).toBeNull();
      expect(dbBill1!.totalPaise).toBe(40950);

      const attemptsAfterUpi = await getDbPaymentAttemptsForBill(dbBill1!.id);
      expect(attemptsAfterUpi).toHaveLength(1);
      expect(attemptsAfterUpi[0].method).toBe("upi");
      expect(attemptsAfterUpi[0].status).toBe("pending");
      expect(attemptsAfterUpi[0].amountPaise).toBe(40950);

      // Guest CANNOT supply simulatedOutcome to mark their own bill paid (403, bill stays open)
      const guestSimRes = await diner1.request.post(
        `${API_PATHS.PAYMENTS_RECONCILE}/${attemptsAfterUpi[0].id}/reconcile`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { simulatedOutcome: "succeeded" },
        }
      );
      expect(guestSimRes.status()).toBe(403);
      const dbBillAfterGuestSim = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillAfterGuestSim!.status).toBe("open");

      // 2. Admin has no manual "mark paid" for online payments (cash buttons disabled + API refuses 409)
      const adminPage = await admin.newPage();
      const adminGuard = attachPageErrorGuard(adminPage);

      // When server paymentMode is not test_only (e.g. gateway), simulator buttons are absent from admin UI
      await adminPage.route(`**${API_PATHS.PROTOTYPE_STATUS}`, async (route) => {
        const resp = await route.fetch();
        const json = (await resp.json()) as Record<string, unknown>;
        await route.fulfill({
          response: resp,
          json: { ...json, paymentMode: "gateway" },
        });
      });
      await adminPage.goto("/admin/billing");
      await expect(adminPage.getByRole("button", { name: "Simulate Gateway Paid (Test)" })).toHaveCount(0);
      await expect(adminPage.getByRole("button", { name: "Simulate Failed (Test)" })).toHaveCount(0);
      await adminPage.unroute(`**${API_PATHS.PROTOTYPE_STATUS}`);

      await adminPage.goto("/admin/billing");

      await expect(adminPage.getByTestId(`admin-verify-cash-${dbBill1!.id}`)).toBeDisabled();
      await expect(adminPage.getByTestId(`admin-mark-cash-collected-${dbBill1!.id}`)).toBeDisabled();
      await expect(
        adminPage.getByText("Online payment pending (cash & bill edits blocked)")
      ).toBeVisible();
      await expect(adminPage.getByRole("button", { name: "Simulate Gateway Paid (Test)" })).toBeVisible();

      const manualCashOnPending = await admin.request.post(
        `${API_PATHS.BILLING_ADMIN}/${dbBill1!.id}/pay-cash`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { idempotencyKey: "manual-cash-blocked" },
        }
      );
      expect(manualCashOnPending.status()).toBe(409);

      // 3. Failed attempt allows retry
      await adminPage.getByRole("button", { name: "Simulate Failed (Test)" }).click();
      await expect(adminPage.locator(".alert-success")).toContainText("failed");

      const attemptsAfterFail = await getDbPaymentAttemptsForBill(dbBill1!.id);
      expect(attemptsAfterFail).toHaveLength(1);
      expect(attemptsAfterFail[0].status).toBe("failed");

      const dbBillStillOpen = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillStillOpen!.status).toBe("open");

      await dinerPage.reload();
      await expect(dinerPage.getByTestId("pay-card-btn")).toBeVisible();

      // 4. Expired attempt also allows retry
      await dinerPage.getByTestId("pay-card-btn").click();
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAYMENT PENDING");

      const attemptsDuringCard = await getDbPaymentAttemptsForBill(dbBill1!.id);
      expect(attemptsDuringCard).toHaveLength(2);
      const cardAttempt1 = attemptsDuringCard.find((a) => a.status === "pending")!;
      expect(cardAttempt1).toBeTruthy();
      expect(cardAttempt1.method).toBe("card");
      expect(cardAttempt1.status).toBe("pending");

      const expireRes = await admin.request.post(
        `${API_PATHS.PAYMENTS_RECONCILE}/${cardAttempt1.id}/reconcile`,
        {
          headers: { "X-Requested-With": "fetch" },
          data: { simulatedOutcome: "expired" },
        }
      );
      expect(expireRes.ok()).toBe(true);

      const attemptsAfterExpire = await getDbPaymentAttemptsForBill(dbBill1!.id);
      expect(attemptsAfterExpire.find((a) => a.id === cardAttempt1.id)?.status).toBe("expired");

      await dinerPage.reload();
      await expect(dinerPage.getByTestId("pay-card-btn")).toBeVisible();

      // 5. Retry with Card and confirm via simulated gateway -> shows PAID (CARD)
      await dinerPage.getByTestId("pay-card-btn").click();
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAYMENT PENDING");

      const attemptsBeforeConfirm = await getDbPaymentAttemptsForBill(dbBill1!.id);
      expect(attemptsBeforeConfirm).toHaveLength(3);
      const cardAttempt2 = attemptsBeforeConfirm.find((a) => a.status === "pending")!;
      expect(cardAttempt2).toBeTruthy();
      expect(cardAttempt2.status).toBe("pending");
      expect(cardAttempt2.providerPaymentId).toBeTruthy();

      await adminPage.reload();
      await adminPage.getByRole("button", { name: "Simulate Gateway Paid (Test)" }).click();
      await expect(adminPage.locator(".alert-success")).toContainText("succeeded");
      await expect(adminPage.getByText("PAID (CARD)")).toBeVisible();

      // Diner sees PAID (CARD) live via bill.paid
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAID (CARD)");
      await expect(dinerPage.getByTestId("pay-card-btn")).toHaveCount(0);

      const dbBillPaid = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillPaid!.status).toBe("paid");
      expect(dbBillPaid!.paidMethod).toBe("card");
      expect(dbBillPaid!.totalPaise).toBe(40950);

      // 6. Repeated confirmation event (webhook replay + new eventId) does not double-pay
      const webhookPayload1 = JSON.stringify({
        eventId: "e2e-evt-repeat-1",
        providerPaymentId: cardAttempt2.providerPaymentId,
        billId: dbBill1!.id,
        amountPaise: dbBill1!.totalPaise,
        status: "succeeded",
      });
      const wh1 = await fetch(`${baseURL}${API_PATHS.PAYMENTS_WEBHOOK}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-payment-signature": signSimulatorWebhook(webhookPayload1),
        },
        body: webhookPayload1,
      });
      expect(wh1.ok, `webhook 1 failed: ${wh1.status} ${await wh1.clone().text()}`).toBe(true);

      const wh2 = await fetch(`${baseURL}${API_PATHS.PAYMENTS_WEBHOOK}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-payment-signature": signSimulatorWebhook(webhookPayload1),
        },
        body: webhookPayload1,
      });
      expect(wh2.ok).toBe(true);
      expect(((await wh2.json()) as { deduplicated: boolean }).deduplicated).toBe(true);

      const attemptsFinal = await getDbPaymentAttemptsForBill(dbBill1!.id);
      expect(attemptsFinal).toHaveLength(3);
      expect(attemptsFinal.filter((a) => a.status === "succeeded")).toHaveLength(1);

      const dbBillFinal = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(dbBillFinal!.status).toBe("paid");
      expect(dbBillFinal!.totalPaise).toBe(40950);

      dinerGuard.assertNoUnexpectedErrors();
      adminGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await waiter.close();
      await admin.close();
    }
  });
});
