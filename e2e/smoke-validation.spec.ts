import { test, expect, type APIResponse, type BrowserContext, type Page } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import {
  getDbBillForSession,
  getDbMenuItems,
  getDbOrdersForSession,
  queryE2eDb,
} from "./helpers/db.js";
import { createE2eAdminClient, E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

interface ApiIssue {
  flow: string;
  method: string;
  route: string;
  status: number;
  code?: string;
  fields?: string[];
}

const VALIDATION_AND_ERROR_ISSUES: ApiIssue[] = [];

function routeFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return rawUrl.split("?")[0] ?? rawUrl;
  }
}

async function inspectResponse(
  flow: string,
  method: string,
  url: string,
  status: number,
  readJson: () => Promise<unknown>
): Promise<void> {
  if (!url.includes("/api/")) return;

  if (status === 400) {
    let parsed: { error?: { code?: string; fields?: string[] } } | null = null;
    try {
      parsed = (await readJson()) as { error?: { code?: string; fields?: string[] } };
    } catch {
      parsed = null;
    }
    if (parsed?.error?.code === "VALIDATION_ERROR") {
      const issue: ApiIssue = {
        flow,
        method,
        route: routeFromUrl(url),
        status,
        code: "VALIDATION_ERROR",
        fields: parsed.error.fields ?? [],
      };
      VALIDATION_AND_ERROR_ISSUES.push(issue);
      console.error(
        `[SMOKE][VALIDATION_ERROR] flow=${flow} ${method} ${issue.route} fields=${JSON.stringify(issue.fields)}`
      );
    }
    return;
  }

  if (status === 429 || status >= 500) {
    let code: string | undefined;
    try {
      const parsed = (await readJson()) as { error?: { code?: string } };
      code = parsed?.error?.code;
    } catch {
      code = undefined;
    }
    const issue: ApiIssue = {
      flow,
      method,
      route: routeFromUrl(url),
      status,
      ...(code ? { code } : {}),
    };
    VALIDATION_AND_ERROR_ISSUES.push(issue);
    console.error(
      `[SMOKE][HTTP_${status}] flow=${flow} ${method} ${issue.route}${code ? ` code=${code}` : ""}`
    );
  }
}

function attachApiResponseWatcher(page: Page, flow: string): ApiIssue[] {
  const localIssues: ApiIssue[] = [];
  const startLen = VALIDATION_AND_ERROR_ISSUES.length;
  page.on("response", (res) => {
    const status = res.status();
    if (status === 400 || status === 429 || status >= 500) {
      void inspectResponse(flow, res.request().method(), res.url(), status, () => res.json()).then(
        () => {
          for (let i = Math.max(startLen, localIssues.length); i < VALIDATION_AND_ERROR_ISSUES.length; i += 1) {
            const candidate = VALIDATION_AND_ERROR_ISSUES[i];
            if (candidate && candidate.flow === flow && !localIssues.includes(candidate)) {
              localIssues.push(candidate);
            }
          }
        }
      );
    }
  });
  return localIssues;
}

async function checkedApiResponse(
  flow: string,
  method: string,
  res: APIResponse
): Promise<APIResponse> {
  const status = res.status();
  if (status === 400 || status === 429 || status >= 500) {
    await inspectResponse(flow, method, res.url(), status, () => res.json());
  }
  return res;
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

function assertNoIssuesForFlow(flow: string, startIdx: number): void {
  const flowIssues = VALIDATION_AND_ERROR_ISSUES.slice(startIdx).filter((i) => i.flow === flow);
  expect(
    flowIssues,
    `Flow ${flow} hit unexpected VALIDATION_ERROR/429/5xx responses: ${JSON.stringify(flowIssues)}`
  ).toEqual([]);
}

// 1x1 valid PNG bytes for menu-import upload test
const TINY_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

// Shared state across sequential flows a -> j
const SMOKE_SUFFIX = String(Math.floor(100000000 + Math.random() * 899999999));
const SMOKE_T1_PHONE = `+91 9${SMOKE_SUFFIX.slice(0, 4)} ${SMOKE_SUFFIX.slice(4)}`;
const SMOKE_LOYALTY_EMAIL = `smoke-loyalty-${SMOKE_SUFFIX}@demo-bistro.test`;
let t1OrderId = "";
let t1CartVersion = 0;

test.describe("Smoke Validation (Flows a-j)", () => {
  test.beforeAll(async () => {
    VALIDATION_AND_ERROR_ISSUES.length = 0;
    await resetAndSeedE2eDatabase();
  });

  test.afterAll(() => {
    if (VALIDATION_AND_ERROR_ISSUES.length > 0) {
      console.error(
        `[SMOKE SUMMARY] Total issues caught: ${VALIDATION_AND_ERROR_ISSUES.length}\n` +
          JSON.stringify(VALIDATION_AND_ERROR_ISSUES, null, 2)
      );
    } else {
      console.log("[SMOKE SUMMARY] 0 VALIDATION_ERROR / 429 / 5xx responses caught across flows a-j.");
    }
  });

  test("flow a: staff login with email OTP (captured-OTP endpoint)", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const ctx = await createRoleContext(browser, "diner", baseURL);
    try {
      const page = await ctx.newPage();
      attachApiResponseWatcher(page, "a");
      await page.goto("/staff/login");
      await page.getByLabel("Work Email").fill(E2E_FIXTURE.staff.waiter.email);
      await page.getByRole("button", { name: "Send 6-Digit Code" }).click();
      await expect(page.locator(".alert-success")).toBeVisible();

      const code = await fetchCapturedOtp(baseURL!, E2E_FIXTURE.staff.waiter.email);
      expect(code).toMatch(/^\d{6}$/);

      await page.getByLabel("Digit 1").fill(code);
      await page.getByRole("button", { name: "Verify & Sign In" }).click();
      await expect(page.getByRole("heading", { name: "Signed In (waiter)" })).toBeVisible();
      await page.getByRole("link", { name: "Open My Tables" }).click();
      await expect(page).toHaveURL(/\/waiter/);
      await page.waitForTimeout(200);
      assertNoIssuesForFlow("a", startIdx);
    } finally {
      await ctx.close();
    }
  });

  test("flow b: guest opens table QR link and enters 4-digit table code", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);
    try {
      const page = await dinerCtx.newPage();
      attachApiResponseWatcher(page, "b");
      await page.goto(`/join?table=${E2E_FIXTURE.tables.t1.qrToken}`);
      await expect(page.getByText(`Table ${E2E_FIXTURE.tables.t1.tableNumber}`)).toBeVisible();

      await page.getByPlaceholder("4829").fill(E2E_FIXTURE.tables.t1.joinCode);
      await page.getByPlaceholder("+91 98765 43210").fill(SMOKE_T1_PHONE);
      await page.getByRole("button", { name: "Join & Control Table" }).click();
      await expect(
        page.getByText(`Controller for Table ${E2E_FIXTURE.tables.t1.tableNumber}`)
      ).toBeVisible();
      await page.getByRole("link", { name: /Browse Menu & Order/i }).click();
      await expect(page).toHaveURL(/\/table\/menu/);
      await page.waitForTimeout(200);
      assertNoIssuesForFlow("b", startIdx);
    } finally {
      await dinerCtx.close();
    }
  });

  test("flow c: guest adds items, changes quantity, removes item, submits cart", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);
    try {
      // Reuse T1 controller by reopening a clean join? T1 already has a controller from flow b,
      // so let's bind a fresh guest session directly via DB-revoked claim or reset controller on T1.
      const admin = await createE2eAdminClient();
      try {
        await admin.query(
          `UPDATE table_sessions SET controller_token_hash = NULL, controller_revoked_at = NULL WHERE id = $1`,
          [E2E_FIXTURE.tables.t1.sessionId]
        );
      } finally {
        await admin.end();
      }
      await joinTableAsController(dinerCtx, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
        phone: SMOKE_T1_PHONE,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonFull = dbMenu.find((m) => m.nameEn === "Mutton Biryani (Full)")!;
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      const page = await dinerCtx.newPage();
      attachApiResponseWatcher(page, "c");

      await page.goto("/table/menu");
      await page.getByTestId(`menu-add-${muttonFull.id}`).click();
      await expect(page.getByRole("button", { name: "Open cart sheet" })).toContainText("1 item in cart");
      await page.getByTestId(`menu-add-${alooBiryani.id}`).click();
      await expect(page.getByRole("button", { name: "Open cart sheet" })).toContainText("2 items in cart");

      await page.getByRole("navigation", { name: "Guest Navigation" }).getByRole("link", { name: "Cart" }).click();
      await expect(page).toHaveURL(/\/table\/cart/);

      // Increase Mutton Biryani qty 1 -> 2
      await page.getByTestId(`cart-inc-${muttonFull.id}`).click();
      await expect(page.getByTestId(`cart-qty-${muttonFull.id}`)).toHaveText("2");

      // Remove Aloo Biryani by decrementing 1 -> 0
      await page.getByTestId(`cart-dec-${alooBiryani.id}`).click();
      await expect(page.getByTestId(`cart-item-${alooBiryani.id}`)).toHaveCount(0);

      // Submit cart
      await page.getByRole("button", { name: "Send Order to Waiter" }).click();
      await expect(page.getByText("Order Submitted (Sent)")).toBeVisible();

      const orders = await getDbOrdersForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(orders.length).toBeGreaterThanOrEqual(1);
      t1OrderId = orders[0].id;
      await page.waitForTimeout(200);
      assertNoIssuesForFlow("c", startIdx);
    } finally {
      await dinerCtx.close();
    }
  });

  test("flow d: guest AI chat message in English and Hindi (dummy AI)", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);
    try {
      const admin = await createE2eAdminClient();
      try {
        await admin.query(
          `UPDATE table_sessions SET controller_token_hash = NULL, controller_revoked_at = NULL WHERE id = $1`,
          [E2E_FIXTURE.tables.t1.sessionId]
        );
      } finally {
        await admin.end();
      }
      await joinTableAsController(dinerCtx, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
        phone: SMOKE_T1_PHONE,
      });

      const page = await dinerCtx.newPage();
      attachApiResponseWatcher(page, "d");
      await page.goto("/table/chat");

      const input = page.getByPlaceholder(/Ask about menu/i);
      const sendBtn = page.getByRole("button", { name: "Send", exact: true });

      // English message
      const enResP = page.waitForResponse(
        (r) => r.url().includes(API_PATHS.AI_CHAT) && r.request().method() === "POST"
      );
      await input.fill("i want to eat something in mutton");
      await sendBtn.click();
      const enRes = await enResP;
      expect(enRes.ok()).toBe(true);

      // Hindi message
      const hiResP = page.waitForResponse(
        (r) => r.url().includes(API_PATHS.AI_CHAT) && r.request().method() === "POST"
      );
      await input.fill("मुझे मटन बिरयानी चाहिए");
      await sendBtn.click();
      const hiRes = await hiResP;
      expect(hiRes.ok()).toBe(true);

      await page.waitForTimeout(200);
      assertNoIssuesForFlow("d", startIdx);
    } finally {
      await dinerCtx.close();
    }
  });

  test("flow e: waiter edits an item and accepts the order", async ({ browser, baseURL }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const waiterCtx = await createRoleContext(browser, "waiter", baseURL);
    try {
      expect(t1OrderId, "expected order from flow c").toBeTruthy();
      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const muttonKasha2 = dbMenu.find((m) => m.nameEn === "Mutton Kasha (2Pc.)")!;

      const page = await waiterCtx.newPage();
      attachApiResponseWatcher(page, "e");
      await page.goto("/waiter/orders");

      await expect(page.getByText(`#${t1OrderId.slice(0, 8)}`)).toBeVisible();

      // Add item
      await page.getByTestId(`waiter-add-item-toggle-${t1OrderId}`).click();
      await page.getByTestId(`waiter-add-search-${t1OrderId}`).fill("Mutton Kasha (2Pc.)");
      await page.getByTestId(`waiter-add-submit-${t1OrderId}-${muttonKasha2.id}`).click();
      await expect(page.getByText("1x Mutton Kasha (2Pc.)", { exact: true })).toBeVisible();

      // Increase qty on existing item
      await page.getByRole("button", { name: "Increase Mutton Biryani (Full)" }).click();
      await expect(page.getByText("3x Mutton Biryani (Full)")).toBeVisible();

      // Accept order
      await page.getByRole("button", { name: "Accept & Send to Kitchen" }).click();
      await expect(page.locator(".pill", { hasText: /^Accepted$/ })).toBeVisible();
      await page.waitForTimeout(200);
      assertNoIssuesForFlow("e", startIdx);
    } finally {
      await waiterCtx.close();
    }
  });

  test("flow f: kitchen starts and marks ready; waiter marks served", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const kitchenCtx = await createRoleContext(browser, "kitchen", baseURL);
    const waiterCtx = await createRoleContext(browser, "waiter", baseURL);
    try {
      const kitchenPage = await kitchenCtx.newPage();
      attachApiResponseWatcher(kitchenPage, "f");
      await kitchenPage.goto("/kitchen");

      const ticketCard = kitchenPage.locator("article", { hasText: "Table T1" });
      await expect(ticketCard.getByText("QUEUED", { exact: true })).toBeVisible();

      await ticketCard.getByRole("button", { name: "Start Preparing" }).click();
      await expect(ticketCard.getByText("PREPARING", { exact: true })).toBeVisible();

      await ticketCard.getByRole("button", { name: "Mark Ready" }).click();
      await expect(ticketCard.getByText("READY", { exact: true })).toBeVisible();

      const waiterPage = await waiterCtx.newPage();
      attachApiResponseWatcher(waiterPage, "f");
      await waiterPage.goto("/waiter/orders");
      await waiterPage.getByTestId(`waiter-mark-served-${t1OrderId}`).click();
      await expect(waiterPage.locator(".pill", { hasText: /^Served$/ })).toBeVisible();
      await kitchenPage.waitForTimeout(200);
      await waiterPage.waitForTimeout(200);
      assertNoIssuesForFlow("f", startIdx);
    } finally {
      await kitchenCtx.close();
      await waiterCtx.close();
    }
  });

  test("flow g: guest requests bill and pays with test online payment", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);
    const adminCtx = await createRoleContext(browser, "admin", baseURL);
    try {
      const admin = await createE2eAdminClient();
      try {
        await admin.query(
          `UPDATE table_sessions SET controller_token_hash = NULL, controller_revoked_at = NULL WHERE id = $1`,
          [E2E_FIXTURE.tables.t1.sessionId]
        );
      } finally {
        await admin.end();
      }
      await joinTableAsController(dinerCtx, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
        phone: SMOKE_T1_PHONE,
      });

      const dinerPage = await dinerCtx.newPage();
      attachApiResponseWatcher(dinerPage, "g");
      await dinerPage.goto("/table/orders");

      await dinerPage.getByTestId("request-bill-btn").click();
      await expect(dinerPage.getByTestId("pay-upi-btn")).toBeVisible();

      await dinerPage.getByTestId("pay-upi-btn").click();
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAYMENT PENDING");

      const adminPage = await adminCtx.newPage();
      attachApiResponseWatcher(adminPage, "g");
      await adminPage.goto("/admin/billing");
      await adminPage.getByRole("button", { name: "Simulate Gateway Paid (Test)" }).click();
      await expect(adminPage.locator(".alert-success")).toContainText("succeeded");
      await expect(dinerPage.getByTestId("diner-bill-status")).toHaveText("PAID (UPI)");
      await dinerPage.waitForTimeout(200);
      await adminPage.waitForTimeout(200);
      assertNoIssuesForFlow("g", startIdx);
    } finally {
      await dinerCtx.close();
      await adminCtx.close();
    }
  });

  test("flow h: cash path on second table (T2): cash intent, cash collected, admin verify paid", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);
    const waiterCtx = await createRoleContext(browser, "waiter", baseURL);
    const adminCtx = await createRoleContext(browser, "admin", baseURL);
    try {
      await joinTableAsController(dinerCtx, {
        qrToken: E2E_FIXTURE.tables.t2.qrToken,
        joinCode: E2E_FIXTURE.tables.t2.joinCode,
        phone: "+91 98765 00002",
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const aloo = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      const addRes = await checkedApiResponse(
        "h",
        "POST",
        await dinerCtx.request.post(API_PATHS.CART_ITEMS, {
          headers: { "X-Requested-With": "fetch" },
          data: { menuItemId: aloo.id, quantity: 1, expectedVersion: 0 },
        })
      );
      expect(addRes.ok()).toBe(true);
      t1CartVersion = (await addRes.json()).cart.version;

      const subRes = await checkedApiResponse(
        "h",
        "POST",
        await dinerCtx.request.post(API_PATHS.CART_SUBMIT, {
          headers: { "X-Requested-With": "fetch" },
          data: { expectedVersion: t1CartVersion, idempotencyKey: "smoke-t2-cash-sub" },
        })
      );
      expect(subRes.ok()).toBe(true);
      const t2OrderId = (await subRes.json()).order.id as string;

      const accRes = await checkedApiResponse(
        "h",
        "POST",
        await waiterCtx.request.post(`${API_PATHS.ORDERS_GUEST}/${t2OrderId}/accept`, {
          headers: { "X-Requested-With": "fetch" },
        })
      );
      expect(accRes.ok()).toBe(true);

      const dinerPage = await dinerCtx.newPage();
      attachApiResponseWatcher(dinerPage, "h");
      await dinerPage.goto("/table/orders");
      await dinerPage.getByTestId("request-bill-btn").click();
      await dinerPage.getByTestId("pay-cash-btn").click();
      await expect(dinerPage.getByTestId("cash-pending-notice")).toBeVisible();

      const t2Bill = await getDbBillForSession(E2E_FIXTURE.tables.t2.sessionId);
      expect(t2Bill).not.toBeNull();

      const waiterPage = await waiterCtx.newPage();
      attachApiResponseWatcher(waiterPage, "h");
      await waiterPage.goto("/waiter/orders");
      await waiterPage.getByTestId(`waiter-cash-collected-btn-${t2Bill!.id}`).click();
      await expect(waiterPage.getByTestId(`waiter-cash-collected-badge-${t2Bill!.id}`)).toBeVisible();

      const adminPage = await adminCtx.newPage();
      attachApiResponseWatcher(adminPage, "h");
      await adminPage.goto("/admin/billing");
      await adminPage.getByTestId(`admin-verify-cash-${t2Bill!.id}`).click();
      await expect(adminPage.locator(".alert-success")).toContainText("Cash payment verified");
      await expect(dinerPage.getByText("PAID (CASH)")).toBeVisible();
      await dinerPage.waitForTimeout(200);
      await waiterPage.waitForTimeout(200);
      await adminPage.waitForTimeout(200);
      assertNoIssuesForFlow("h", startIdx);
    } finally {
      await dinerCtx.close();
      await waiterCtx.close();
      await adminCtx.close();
    }
  });

  test("flow i: loyalty enroll with phone + email OTP, earn stamp, redeem when allowed", async ({
    browser,
    baseURL,
  }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const dinerCtx = await createRoleContext(browser, "diner", baseURL);
    try {
      const phone = SMOKE_T1_PHONE; // owner of T1 paid bill from flow g
      const email = SMOKE_LOYALTY_EMAIL;
      const t1Bill = await getDbBillForSession(E2E_FIXTURE.tables.t1.sessionId);
      expect(t1Bill).not.toBeNull();

      const page = await dinerCtx.newPage();
      attachApiResponseWatcher(page, "i");
      await page.goto("/loyalty");

      await page.getByRole("button", { name: "Enroll New Card" }).click();
      await page.getByLabel("Restaurant Slug").fill(E2E_FIXTURE.restaurantSlug);
      await page.getByLabel("Primary Phone Number").fill(phone);
      await page.getByLabel("Email Address (for one-time code)").fill(email);
      await page.getByRole("button", { name: "Send Email Verification Code" }).click();
      await expect(page.locator(".alert-success")).toContainText("Verification code sent");

      const code = await fetchCapturedOtp(baseURL!, email);
      await page.getByPlaceholder("6-digit OTP").fill(code);
      await page.getByRole("button", { name: "Verify Code" }).click();
      await expect(page.locator(".alert-success")).toContainText("Loyalty card created!");
      await expect(page.getByText("2 Stamps", { exact: true })).toBeVisible();

      // Top up card with ledger entry to 5 stamps so redemption is allowed
      const cardRow = await queryE2eDb(async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT id FROM loyalty_cards WHERE verified_email = lower($1) LIMIT 1`,
          [email]
        );
        return res.rows[0];
      });
      expect(cardRow).toBeTruthy();

      const admin = await createE2eAdminClient();
      try {
        await admin.query(
          `INSERT INTO stamp_ledger_entries (
             restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type
           )
           SELECT restaurant_id, id, primary_diner_id, NULL, CURRENT_DATE - 2, 3, 'opening_balance'
           FROM loyalty_cards WHERE id = $1`,
          [cardRow!.id]
        );
        await admin.query(`UPDATE loyalty_cards SET stamp_count = 5 WHERE id = $1`, [cardRow!.id]);
      } finally {
        await admin.end();
      }

      await page.reload();
      await expect(page.getByText("5 Stamps", { exact: true })).toBeVisible();
      await page.getByPlaceholder("Bill ID for redemption").fill(t1Bill!.id);
      await page.getByRole("button", { name: "Redeem 5-Stamp Reward" }).click();
      await expect(page.locator(".alert-success")).toContainText("Redeemed 5_stamp reward");
      await page.waitForTimeout(200);
      assertNoIssuesForFlow("i", startIdx);
    } finally {
      await dinerCtx.close();
    }
  });

  test("flow j: admin AI menu import upload, review, publish", async ({ browser, baseURL }) => {
    const startIdx = VALIDATION_AND_ERROR_ISSUES.length;
    const adminCtx: BrowserContext = await createRoleContext(browser, "admin", baseURL);
    try {
      const page = await adminCtx.newPage();
      attachApiResponseWatcher(page, "j");

      // Step 1: exercise real file upload input & POST /api/admin/menu-imports
      await page.goto("/admin/menu");
      await expect(page.getByRole("heading", { name: "AI Menu Import (Sarvam)" })).toBeVisible();

      const fileInput = page.locator('input[type="file"]');
      await fileInput.setInputFiles({
        name: "smoke-menu.png",
        mimeType: "image/png",
        buffer: TINY_PNG_BYTES,
      });
      const uploadResP = page.waitForResponse(
        (r) =>
          r.url().includes(API_PATHS.ADMIN_MENU_IMPORTS) &&
          r.request().method() === "POST" &&
          !r.url().includes("/publish") &&
          !r.url().includes("/retry")
      );
      await page.getByRole("button", { name: "Upload & Extract Menu" }).click();
      const uploadRes = await uploadResP;
      expect(uploadRes.status()).toBe(202);

      // Step 2: seed a ready_for_review job (since dummy env has no SARVAM_API_KEY)
      // and drive the real review + Publish Approved UI against Zod validation.
      const reviewJobId = "e2e00000-0000-4000-8000-000000000999";
      const admin = await createE2eAdminClient();
      try {
        await admin.query(
          `INSERT INTO menu_import_jobs (
             id, restaurant_id, created_by_staff_id, source_filename, mime_type,
             file_size_bytes, page_count, status, parse_status, extracted_items,
             created_at, updated_at
           )
           VALUES (
             $1, $2, $3, 'seeded-review.pdf', 'application/pdf',
             1024, 1, 'ready_for_review', 'completed', $4::jsonb,
             now() + interval '1 second', now() + interval '1 second'
           )`,
          [
            reviewJobId,
            E2E_FIXTURE.restaurantId,
            E2E_FIXTURE.staff.admin.id,
            JSON.stringify([
              {
                draftId: "draft-smoke-1",
                categoryName: "Starters",
                nameEn: "Paneer Tikka Smoke",
                nameHi: "पनीर टिक्का",
                nameBn: null,
                priceRupees: 220,
                prepMinutes: 15,
                dietaryTag: "veg",
                descriptionEn: "Grilled cottage cheese starter.",
                descriptionHi: null,
                descriptionBn: null,
                descriptionIsAi: false,
                allergenTags: ["dairy"],
                searchAliases: ["paneer"],
                confidence: "high",
                needsReview: false,
              },
            ]),
          ]
        );
      } finally {
        await admin.end();
      }

      await page.reload();
      const publishBtn = page.getByRole("button", { name: /Publish Approved \(1\)/ });
      await expect(publishBtn).toBeVisible();
      const publishResP = page.waitForResponse(
        (r) => r.url().includes(`/publish`) && r.request().method() === "POST"
      );
      await publishBtn.click();
      const publishRes = await publishResP;
      expect(publishRes.ok(), `publish failed with HTTP ${publishRes.status()}`).toBe(true);
      await expect(page.getByText(/Published:/)).toBeVisible();
      await page.waitForTimeout(200);
      assertNoIssuesForFlow("j", startIdx);
    } finally {
      await adminCtx.close();
    }
  });
});
