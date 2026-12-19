import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext } from "./helpers/auth.js";
import { queryE2eDb } from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Printable Table QR Codes & /join Friendly Errors", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("admin sees printable QR cards, print media hides nav, waiter is refused, and /join handles missing/invalid/deactivated tokens", async ({
    browser,
    baseURL,
  }) => {
    const adminCtx = await createRoleContext(browser, "admin", baseURL);
    const waiterCtx = await createRoleContext(browser, "waiter", baseURL);
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);

    try {
      // 1. Admin opens /admin/setup and navigates to /admin/setup/qr
      const adminPage = await adminCtx.newPage();
      const adminGuard = attachPageErrorGuard(adminPage);
      await adminPage.goto("/admin/setup");
      await adminPage.getByTestId("open-printable-qr-link").click();
      await expect(adminPage).toHaveURL(/\/admin\/setup\/qr/);

      // Localhost warning visible in local E2E environment
      await expect(adminPage.getByTestId("localhost-qr-warning")).toBeVisible();
      await expect(adminPage.getByTestId("localhost-qr-warning")).toContainText(
        "These QR codes point to a local address and will not work for guests. Set the public domain before printing."
      );

      // Verify one card per active table in DB and matching /join?table= URL
      const dbTables = await queryE2eDb(async (client) => {
        const res = await client.query<{
          id: string;
          table_number: string;
          qr_token: string;
          is_active: boolean;
        }>(
          `SELECT id, table_number, qr_token, is_active
           FROM tables
           WHERE restaurant_id = $1
           ORDER BY table_number ASC`,
          [E2E_FIXTURE.restaurantId]
        );
        return res.rows;
      });
      const activeTables = dbTables.filter((t) => t.is_active);
      expect(activeTables).toHaveLength(3);

      for (const tbl of activeTables) {
        const card = adminPage.getByTestId(`qr-card-${tbl.table_number}`);
        await expect(card).toBeVisible();
        await expect(card).toContainText(E2E_FIXTURE.restaurantName);
        await expect(card).toContainText(`Table ${tbl.table_number}`);
        await expect(card).toContainText("Scan with your phone camera to order");

        const qrImg = card.locator("img.qr-print-image");
        await expect(qrImg).toHaveAttribute("src", /^data:image\/png;base64,/);

        const encodedUrl = await card.getAttribute("data-qr-url");
        expect(encodedUrl).toBeTruthy();
        const parsed = new URL(encodedUrl!);
        expect(parsed.pathname).toBe("/join");
        expect(parsed.searchParams.get("table")).toBe(tbl.qr_token);
      }

      // 2. Emulate print media: navigation & action buttons hidden, QR cards & images remain visible
      await adminPage.emulateMedia({ media: "print" });
      await expect(adminPage.locator(".admin-sidebar")).toBeHidden();
      await expect(adminPage.locator(".admin-topbar")).toBeHidden();
      await expect(adminPage.getByTestId("print-all-qr")).toBeHidden();
      await expect(adminPage.getByTestId("qr-card-T1")).toBeVisible();
      await expect(adminPage.getByTestId("qr-card-T1").locator("img.qr-print-image")).toBeVisible();
      await adminPage.emulateMedia({ media: "screen" });

      // 3. Waiter context is refused on /admin/setup/qr
      const waiterPage = await waiterCtx.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterGuard.allowingStatuses([403], async () => {
        await waiterPage.goto("/admin/setup/qr");
        await expect(waiterPage.locator(".alert-error")).toBeVisible();
        await expect(waiterPage.getByTestId("qr-print-grid")).toHaveCount(0);
      });

      // 4. /join with missing or whitespace ?table= makes NO API call and shows friendly message
      const dinerPage = await dinerCtx.newPage();
      const dinerGuard = attachPageErrorGuard(dinerPage);
      let joinInfoCalls = 0;
      dinerPage.on("request", (req) => {
        if (req.url().includes(API_PATHS.GUEST_JOIN_INFO)) {
          joinInfoCalls += 1;
        }
      });

      await dinerPage.goto("/join");
      await expect(dinerPage.getByTestId("join-missing-qr")).toBeVisible();
      await expect(
        dinerPage.getByText("Please scan the QR code on your table to start ordering")
      ).toBeVisible();
      expect(joinInfoCalls).toBe(0);

      await dinerPage.goto("/join?table=%20%20");
      await expect(dinerPage.getByTestId("join-missing-qr")).toBeVisible();
      expect(joinInfoCalls).toBe(0);

      // 5. /join with unknown token shows generic friendly error without leaking restaurant/table info
      await dinerGuard.allowingStatuses([404], async () => {
        await dinerPage.goto("/join?table=totally-unknown-garbage-token");
        await expect(dinerPage.getByTestId("join-invalid-qr")).toBeVisible();
        await expect(
          dinerPage.getByText("This table code is not working. Please ask a staff member for help.")
        ).toBeVisible();
        await expect(dinerPage.getByText(E2E_FIXTURE.restaurantName)).toHaveCount(0);
      });

      // 6. Deactivate T3 -> /join with T3's token shows the same generic message, and /admin/setup/qr hides T3
      const t3 = activeTables.find((t) => t.table_number === "T3")!;
      const deactivateRes = await adminCtx.request.post(
        `${API_PATHS.ADMIN_TABLES}/${t3.id}/deactivate`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(deactivateRes.ok()).toBe(true);

      await dinerGuard.allowingStatuses([404], async () => {
        await dinerPage.goto(`/join?table=${encodeURIComponent(t3.qr_token)}`);
        await expect(dinerPage.getByTestId("join-invalid-qr")).toBeVisible();
        await expect(
          dinerPage.getByText("This table code is not working. Please ask a staff member for help.")
        ).toBeVisible();
        await expect(dinerPage.getByText(E2E_FIXTURE.restaurantName)).toHaveCount(0);
        await expect(dinerPage.getByText("Table T3")).toHaveCount(0);
      });

      await adminPage.reload();
      await expect(adminPage.getByTestId("qr-card-T1")).toBeVisible();
      await expect(adminPage.getByTestId("qr-card-T2")).toBeVisible();
      await expect(adminPage.getByTestId("qr-card-T3")).toHaveCount(0);

      adminGuard.assertNoUnexpectedErrors();
      waiterGuard.assertNoUnexpectedErrors();
      dinerGuard.assertNoUnexpectedErrors();
    } finally {
      await adminCtx.close();
      await waiterCtx.close();
      await dinerCtx.close();
    }
  });
});
