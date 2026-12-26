import crypto from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbBillForSession,
  getDbMenuItems,
  getDbOrdersForSession,
  getDbPaymentAttemptsForBill,
  queryE2eDb,
} from "./helpers/db.js";
import { createE2eAdminClient, E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

const TEST_SIMULATOR_WEBHOOK_SECRET = "test-only-payment-webhook-secret";

function signSimulatorWebhook(rawBody: string): string {
  return crypto
    .createHmac("sha256", TEST_SIMULATOR_WEBHOOK_SECRET)
    .update(rawBody)
    .digest("hex");
}

async function fetchCapturedOtp(baseURL: string, email: string): Promise<string> {
  const res = await fetch(
    `${baseURL}/api/test/captured-otp?email=${encodeURIComponent(email)}`
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch captured OTP: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { code: string };
  return body.code;
}

interface ApiIssue {
  method: string;
  route: string;
  status: number;
  code?: string;
  fields?: string[];
}

function attachStrictApiWatcher(page: Page, issues: ApiIssue[]): void {
  page.on("response", (res) => {
    const url = res.url();
    if (!url.includes("/api/")) return;
    const status = res.status();
    if (status === 400 || status === 429 || status >= 500) {
      void res
        .json()
        .catch(() => null)
        .then((body: { error?: { code?: string; fields?: string[] } } | null) => {
          if (status === 400 && body?.error?.code !== "VALIDATION_ERROR") return;
          let route = url;
          try {
            route = new URL(url).pathname;
          } catch {
            // ignore parse failure
          }
          const issue: ApiIssue = {
            method: res.request().method(),
            route,
            status,
            ...(body?.error?.code ? { code: body.error.code } : {}),
            ...(body?.error?.fields ? { fields: body.error.fields } : {}),
          };
          issues.push(issue);
          console.error(`[LOYALTY-EARN-STAMP] unexpected API response:`, JSON.stringify(issue));
        });
    }
  });
}

test.describe("Loyalty Earn Stamp via Real Paid Bill", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("earns +1 stamp on paid bill without seeded stamps, blocks duplicate per bill, and blocks second stamp same day", async ({
    browser,
    baseURL,
  }) => {
    const issues: ApiIssue[] = [];
    const phoneSuffix = String(Math.floor(100000000 + Math.random() * 899999999));
    const phone = `+91 9${phoneSuffix.slice(0, 4)} ${phoneSuffix.slice(4)}`;
    const email = `earn-stamp-${phoneSuffix}@demo-bistro.test`;

    const diner = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const kitchen = await createRoleContext(browser, "kitchen", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonFull = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;

      // 1. First bill so the guest can enroll via the real /loyalty UI
      await joinTableAsController(diner, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
        phone,
      });

      const loyaltyPage = await diner.newPage();
      attachStrictApiWatcher(loyaltyPage, issues);
      await loyaltyPage.goto("/loyalty");
      await loyaltyPage.getByRole("button", { name: "Enroll New Card" }).click();
      await loyaltyPage.getByLabel("Restaurant Slug").fill(E2E_FIXTURE.restaurantSlug);
      await loyaltyPage.getByLabel("Primary Phone Number").fill(phone);
      await loyaltyPage.getByLabel("Email Address (for one-time code)").fill(email);
      await loyaltyPage.getByRole("button", { name: "Send Email Verification Code" }).click();
      await expect(loyaltyPage.locator(".alert-success")).toContainText("Verification code sent");

      const otpCode = await fetchCapturedOtp(baseURL!, email);
      await loyaltyPage.getByPlaceholder("6-digit OTP").fill(otpCode);
      await loyaltyPage.getByRole("button", { name: "Verify Code" }).click();
      await expect(loyaltyPage.locator(".alert-success")).toContainText("Loyalty card created!");
      await expect(loyaltyPage.getByText("2 Stamps", { exact: true })).toBeVisible();

      // Move the enrollment slot to yesterday so today's real paid bill can earn +1
      // (no stamp rows are seeded).
      const adminDb = await createE2eAdminClient();
      try {
        await adminDb.query(
          `UPDATE stamp_ledger_entries
           SET earned_date = CURRENT_DATE - 1
           WHERE entry_type = 'enroll'`
        );
      } finally {
        await adminDb.end();
      }

      // 2. Full real flow on Table T1: order -> waiter accept -> kitchen ready -> waiter served -> online pay
      const dinerPage = await diner.newPage();
      attachStrictApiWatcher(dinerPage, issues);
      await dinerPage.goto("/table/menu");
      await dinerPage.getByTestId(`menu-add-${muttonFull.id}`).click();
      await expect(dinerPage.getByRole("button", { name: "Open cart sheet" })).toContainText("1 item in cart");
      await dinerPage.getByRole("navigation", { name: "Guest Navigation" }).getByRole("link", { name: "Cart" }).click();
      await dinerPage.getByRole("button", { name: "Send Order to Waiter" }).click();
      await expect(dinerPage.getByText("Order Submitted (Sent)")).toBeVisible();

      const t1Orders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(t1Orders).toHaveLength(1);
      const order1Id = t1Orders[0].id;

      const waiterPage = await waiter.newPage();
      attachStrictApiWatcher(waiterPage, issues);
      await waiterPage.goto("/waiter/orders");
      await waiterPage.getByRole("button", { name: "Accept & Send to Kitchen" }).click();
      await expect(waiterPage.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();

      const kitchenPage = await kitchen.newPage();
      attachStrictApiWatcher(kitchenPage, issues);
      await kitchenPage.goto("/kitchen");
      const ticket1 = kitchenPage.locator("article", { hasText: "Table T1" });
      await ticket1.getByRole("button", { name: "Start Preparing" }).click();
      await expect(ticket1.getByText("PREPARING", { exact: true })).toBeVisible();
      await ticket1.getByRole("button", { name: "Mark Ready" }).click();
      await expect(ticket1.getByText("READY", { exact: true })).toBeVisible();

      await waiterPage.getByTestId(`waiter-mark-served-${order1Id}`).click();
      await expect(waiterPage.locator(".pill", { hasText: /^Served$/ })).toBeVisible();

      await dinerPage.goto("/table/orders");
      await dinerPage.getByTestId("request-bill-btn").click();
      await dinerPage.getByTestId("pay-upi-btn").click();
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAYMENT PENDING");

      const adminPage = await admin.newPage();
      attachStrictApiWatcher(adminPage, issues);
      await adminPage.goto("/admin/billing");
      await adminPage.getByRole("button", { name: "Simulate Gateway Paid (Test)" }).click();
      await expect(adminPage.locator(".alert-success")).toContainText("succeeded");
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAID (UPI)");

      const bill1 = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(bill1).not.toBeNull();
      expect(bill1!.status).toBe("paid");

      // Assert loyalty card now shows exactly 3 Stamps (+1 from real paid bill)
      await loyaltyPage.reload();
      await expect(loyaltyPage.getByText("3 Stamps", { exact: true })).toBeVisible();

      const earnRowsBill1 = await queryE2eDb(async (client) => {
        const res = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM stamp_ledger_entries
           WHERE bill_id = $1 AND entry_type = 'earn'`,
          [bill1!.id]
        );
        return res.rows[0]!.cnt;
      });
      expect(earnRowsBill1).toBe(1);

      // 3. One-stamp-per-bill rule: replay webhook (same eventId and new eventId)
      const attempts1 = await getDbPaymentAttemptsForBill(bill1!.id);
      const paidAttempt1 = attempts1.find((a) => a.status === "succeeded")!;
      expect(paidAttempt1).toBeTruthy();

      for (const evtId of ["e2e-stamp-replay-1", "e2e-stamp-replay-2"]) {
        const payload = JSON.stringify({
          eventId: evtId,
          providerPaymentId: paidAttempt1.providerPaymentId,
          billId: bill1!.id,
          amountPaise: bill1!.totalPaise,
          status: "succeeded",
        });
        const whRes = await fetch(`${baseURL}${API_PATHS.PAYMENTS_WEBHOOK}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-payment-signature": signSimulatorWebhook(payload),
          },
          body: payload,
        });
        expect(whRes.status).toBe(200);
      }

      await loyaltyPage.reload();
      await expect(loyaltyPage.getByText("3 Stamps", { exact: true })).toBeVisible();

      // 4. One-stamp-per-day rule: a second paid bill on the same day earns NO extra stamp
      const cleanRes = await waiter.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/mark-clean`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(cleanRes.ok()).toBe(true);

      const openRes = await waiter.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/open-session`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(openRes.ok()).toBe(true);
      const session2 = (await openRes.json()).session as { id: string; joinCode: string };

      await joinTableAsController(diner, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: session2.joinCode,
        phone,
      });

      const add2 = await diner.request.post(API_PATHS.CART_ITEMS, {
        headers: { "X-Requested-With": "fetch" },
        data: { menuItemId: muttonFull.id, quantity: 1, expectedVersion: 0 },
      });
      expect(add2.ok()).toBe(true);
      const cart2 = (await add2.json()).cart;

      const sub2 = await diner.request.post(API_PATHS.CART_SUBMIT, {
        headers: { "X-Requested-With": "fetch" },
        data: { expectedVersion: cart2.version, idempotencyKey: "earn-stamp-s2-sub" },
      });
      expect(sub2.ok()).toBe(true);
      const order2Id = (await sub2.json()).order.id as string;

      const acc2 = await waiter.request.post(`${API_PATHS.ORDERS_GUEST}/${order2Id}/accept`, {
        headers: { "X-Requested-With": "fetch" },
      });
      expect(acc2.ok()).toBe(true);

      await dinerPage.goto("/table/orders");
      await dinerPage.getByTestId("request-bill-btn").click();
      await dinerPage.getByTestId("pay-card-btn").click();
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAYMENT PENDING");

      await adminPage.reload();
      await adminPage.getByRole("button", { name: "Simulate Gateway Paid (Test)" }).click();
      await expect(adminPage.locator(".alert-success")).toContainText("succeeded");
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAID (CARD)");

      await loyaltyPage.reload();
      await expect(loyaltyPage.getByText("3 Stamps", { exact: true })).toBeVisible();

      expect(issues, `Unexpected VALIDATION_ERROR/429/5xx: ${JSON.stringify(issues)}`).toEqual([]);
    } finally {
      await diner.close();
      await waiter.close();
      await kitchen.close();
      await admin.close();
    }
  });
});
