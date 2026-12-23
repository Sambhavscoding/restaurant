import { test, expect } from "@playwright/test";
import { createRoleContext } from "./helpers/auth.js";
import { createE2eAdminClient, E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

test.describe("Menu Import Price Rule (> 0)", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("blocks publish with inline message when price is 0, sends no request, and succeeds once fixed", async ({
    browser,
    baseURL,
  }) => {
    const adminCtx = await createRoleContext(browser, "admin", baseURL);
    try {
      const reviewJobId = "e2e00000-0000-4000-8000-000000000991";
      const draftId = "draft-price-zero-1";
      const admin = await createE2eAdminClient();
      try {
        await admin.query(
          `INSERT INTO menu_import_jobs (
             id, restaurant_id, created_by_staff_id, source_filename, mime_type,
             file_size_bytes, page_count, status, parse_status, extracted_items
           )
           VALUES (
             $1, $2, $3, 'price-rule-test.pdf', 'application/pdf',
             1024, 1, 'ready_for_review', 'completed', $4::jsonb
           )`,
          [
            reviewJobId,
            E2E_FIXTURE.restaurantId,
            E2E_FIXTURE.staff.admin.id,
            JSON.stringify([
              {
                draftId,
                categoryName: "Starters",
                nameEn: "Zero Price Dish",
                nameHi: null,
                nameBn: null,
                priceRupees: 0,
                prepMinutes: 10,
                dietaryTag: "veg",
                descriptionEn: "Complimentary sample row.",
                descriptionHi: null,
                descriptionBn: null,
                descriptionIsAi: false,
                allergenTags: [],
                searchAliases: [],
                confidence: "high",
                needsReview: false,
              },
            ]),
          ]
        );
      } finally {
        await admin.end();
      }

      const page = await adminCtx.newPage();
      let publishRequestsSent = 0;
      page.on("request", (req) => {
        if (req.url().includes("/publish") && req.method() === "POST") {
          publishRequestsSent += 1;
        }
      });

      await page.goto("/admin/menu");
      await expect(page.getByTestId(`price-error-${draftId}`)).toHaveText(
        "Price must be greater than 0"
      );

      const publishBtn = page.getByRole("button", { name: /Publish Approved \(1\)/ });
      await expect(publishBtn).toBeDisabled();
      expect(publishRequestsSent).toBe(0);

      // Fix price to a positive value
      const priceInput = page.getByLabel("Price for Zero Price Dish");
      await priceInput.fill("199");
      await expect(page.getByTestId(`price-error-${draftId}`)).toHaveCount(0);
      await expect(publishBtn).toBeEnabled();

      const publishResP = page.waitForResponse(
        (r) => r.url().includes(`/publish`) && r.request().method() === "POST"
      );
      await publishBtn.click();
      const publishRes = await publishResP;
      expect(publishRes.status()).toBe(200);
      expect(publishRequestsSent).toBe(1);
      await expect(page.getByText(/Published:/)).toBeVisible();
    } finally {
      await adminCtx.close();
    }
  });
});
