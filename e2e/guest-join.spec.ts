import { test, expect } from "@playwright/test";
import { createRoleContext } from "./helpers/auth.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

/**
 * Step 1: Guest QR Join & Single-Controller Enforcement
 *
 * Steps:
 * 1. Reset and seed the local E2E database.
 * 2. Open `/join?table=<T1_qr_token>` in Diner Context 1 and verify table details load from the API.
 * 3. Submit a wrong 4-digit join code and verify it is refused.
 * 4. Submit the correct 4-digit join code (`4829`) and verify Diner Context 1 becomes table controller.
 * 5. Navigate to `/table/menu` and verify `Table T1` + `Controller` are active.
 * 6. Open `/join?table=<T1_qr_token>` in Diner Context 2 (separate browser context) and verify it is blocked because only one controller is allowed.
 */
test.describe("Guest QR Join & Single Controller", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("diner joins with valid code, wrong code is refused, and second browser context is blocked", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const diner2 = await createRoleContext(browser, "diner", baseURL);

    try {
      const page1 = await diner1.newPage();
      await page1.goto(`/join?table=${E2E_FIXTURE.tables.t1.qrToken}`);

      // Table details loaded from /api/guest/join-info
      await expect(page1.getByText(`Table ${E2E_FIXTURE.tables.t1.tableNumber}`)).toBeVisible();
      await expect(page1.getByRole("heading", { name: E2E_FIXTURE.restaurantName })).toBeVisible();

      // Wrong 4-digit code is refused
      await page1.getByPlaceholder("e.g. 4829").fill("9999");
      await page1.getByPlaceholder("+91 98765 43210").fill("+91 98765 43210");
      await page1.getByRole("button", { name: "Join & Control Table" }).click();
      await expect(page1.locator(".badge-warn")).toBeVisible();

      // Correct 4-digit code joins as table controller
      await page1.getByPlaceholder("e.g. 4829").fill(E2E_FIXTURE.tables.t1.joinCode);
      await page1.getByRole("button", { name: "Join & Control Table" }).click();
      await expect(
        page1.getByText(`Controller for Table ${E2E_FIXTURE.tables.t1.tableNumber}`)
      ).toBeVisible();

      // Navigate to tap menu as active controller
      await page1.getByRole("link", { name: /Browse Menu & Order/i }).click();
      await expect(page1).toHaveURL(/\/table\/menu/);
      await expect(page1.getByText(`Table ${E2E_FIXTURE.tables.t1.tableNumber}`)).toBeVisible();
      await expect(page1.getByText("Controller", { exact: true })).toBeVisible();

      // Second isolated browser context cannot join the already-controlled table
      const page2 = await diner2.newPage();
      await page2.goto(`/join?table=${E2E_FIXTURE.tables.t1.qrToken}`);
      await expect(
        page2.getByText(
          "This table is already being ordered by another guest. Please ask them or call a waiter."
        )
      ).toBeVisible();
      await expect(page2.getByRole("button", { name: "Join & Control Table" })).toHaveCount(0);
    } finally {
      await diner1.close();
      await diner2.close();
    }
  });
});
