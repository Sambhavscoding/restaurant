import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext } from "./helpers/auth.js";
import { queryE2eDb } from "./helpers/db.js";
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { createE2eAdminClient, E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

async function fetchCapturedOtp(baseURL: string, email: string): Promise<string> {
  const res = await fetch(
    `${baseURL}/api/test/captured-otp?email=${encodeURIComponent(email)}`
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch captured OTP for ${email}: ${res.status}`);
  }
  const body = (await res.json()) as { code: string };
  return body.code;
}

test.describe("Staff Login with Email OTP", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("handles unknown email, 60s cooldown, 3/5 wrong codes invalidation, role landings, admin URL block for waiter, and logout invalidation", async ({
    browser,
    baseURL,
  }) => {
    const waiterCtx = await createRoleContext(browser, "diner", baseURL);
    const kitchenCtx = await createRoleContext(browser, "diner", baseURL);
    const adminCtx = await createRoleContext(browser, "diner", baseURL);

    try {
      // 1. Unknown email gets the exact same generic response as a known email
      const unknownReq = await waiterCtx.request.post(API_PATHS.STAFF_AUTH_REQUEST_OTP, {
        headers: { "X-Requested-With": "fetch" },
        data: { email: "nobody@demo-bistro.test" },
      });
      expect(unknownReq.ok()).toBe(true);
      const unknownBody = await unknownReq.json();

      const waiterPage = await waiterCtx.newPage();
      const waiterGuard = attachPageErrorGuard(waiterPage);
      await waiterPage.goto("/staff/login");

      // Watch request-otp response to verify OTP code is never in API response
      const otpReqPromise = waiterPage.waitForResponse(
        (r) =>
          r.url().includes(API_PATHS.STAFF_AUTH_REQUEST_OTP) &&
          r.request().method() === "POST"
      );
      await waiterPage.getByLabel("Work Email").fill(E2E_FIXTURE.staff.waiter.email);
      await waiterPage.getByRole("button", { name: "Send 6-Digit Code" }).click();
      const otpReqResp = await otpReqPromise;
      const otpReqBody = await otpReqResp.json();
      expect(otpReqBody).toEqual(unknownBody);

      const capturedWaiterCode1 = await fetchCapturedOtp(
        baseURL!,
        E2E_FIXTURE.staff.waiter.email
      );
      expect(capturedWaiterCode1).toMatch(/^\d{6}$/);
      expect(JSON.stringify(otpReqBody)).not.toContain(capturedWaiterCode1);

      // 2. Second request inside 60 seconds returns the same generic 200 response
      //    (does not reveal whether the email belongs to staff) and blocks sending a new code.
      const cooldownRes = await waiterCtx.request.post(API_PATHS.STAFF_AUTH_REQUEST_OTP, {
        headers: { "X-Requested-With": "fetch" },
        data: { email: E2E_FIXTURE.staff.waiter.email },
      });
      expect(cooldownRes.status()).toBe(200);
      expect(await cooldownRes.json()).toEqual(unknownBody);
      const capturedAfterCooldown = await fetchCapturedOtp(
        baseURL!,
        E2E_FIXTURE.staff.waiter.email
      );
      expect(capturedAfterCooldown).toBe(capturedWaiterCode1);

      // 3. Wrong code 3 times shows errors; 5 wrong codes invalidate challenge; correct code then refused
      const wrongCode = capturedWaiterCode1 === "000000" ? "111111" : "000000";
      await waiterGuard.allowingStatuses([401], async () => {
        for (let attempt = 1; attempt <= 3; attempt++) {
          await waiterPage.getByLabel("Digit 1").fill(wrongCode);
          await waiterPage.getByRole("button", { name: "Verify & Sign In" }).click();
          await expect(waiterPage.locator(".alert-error")).toBeVisible();
        }
      });

      const dbAfter3 = await queryE2eDb(async (client) => {
        const res = await client.query<{ wrong_attempts: number; invalidated_at: Date | null }>(
          `SELECT wrong_attempts, invalidated_at
           FROM otp_challenges
           WHERE purpose = 'staff_login' AND email_normalized = lower($1)
           ORDER BY created_at DESC LIMIT 1`,
          [E2E_FIXTURE.staff.waiter.email]
        );
        return res.rows[0];
      });
      expect(dbAfter3!.wrong_attempts).toBe(3);
      expect(dbAfter3!.invalidated_at).toBeNull();

      // 4th and 5th wrong codes + invalidated correct code
      await waiterGuard.allowingStatuses([401], async () => {
        for (let attempt = 4; attempt <= 5; attempt++) {
          await waiterPage.getByLabel("Digit 1").fill(wrongCode);
          await waiterPage.getByRole("button", { name: "Verify & Sign In" }).click();
          await expect(waiterPage.locator(".alert-error")).toBeVisible();
        }
      });

      const dbAfter5 = await queryE2eDb(async (client) => {
        const res = await client.query<{ wrong_attempts: number; invalidated_at: Date | null }>(
          `SELECT wrong_attempts, invalidated_at
           FROM otp_challenges
           WHERE purpose = 'staff_login' AND email_normalized = lower($1)
           ORDER BY created_at DESC LIMIT 1`,
          [E2E_FIXTURE.staff.waiter.email]
        );
        return res.rows[0];
      });
      expect(dbAfter5!.wrong_attempts).toBe(5);
      expect(dbAfter5!.invalidated_at).not.toBeNull();

      // Correct code from invalidated challenge is refused
      await waiterGuard.allowingStatuses([401], async () => {
        await waiterPage.getByLabel("Digit 1").fill(capturedWaiterCode1);
        await waiterPage.getByRole("button", { name: "Verify & Sign In" }).click();
        await expect(waiterPage.locator(".alert-error")).toBeVisible();
      });

      // Age challenge past 60s cooldown in DB so waiter can request a fresh OTP
      const adminClient = await createE2eAdminClient();
      try {
        await adminClient.query(
          `UPDATE otp_challenges
           SET created_at = now() - interval '61 seconds'
           WHERE purpose = 'staff_login' AND email_normalized = lower($1)`,
          [E2E_FIXTURE.staff.waiter.email]
        );
      } finally {
        await adminClient.end();
      }

      await waiterPage.getByRole("button", { name: "Change Email" }).click();
      await waiterPage.getByRole("button", { name: "Send 6-Digit Code" }).click();
      await expect(waiterPage.locator(".alert-success")).toBeVisible();

      const capturedWaiterCode2 = await fetchCapturedOtp(
        baseURL!,
        E2E_FIXTURE.staff.waiter.email
      );
      await waiterPage.getByLabel("Digit 1").fill(capturedWaiterCode2);
      await waiterPage.getByRole("button", { name: "Verify & Sign In" }).click();
      await expect(waiterPage.getByRole("heading", { name: "Signed In (waiter)" })).toBeVisible();
      await waiterPage.getByRole("link", { name: "Open My Tables" }).click();
      await expect(waiterPage).toHaveURL(/\/waiter/);
      await expect(waiterPage.getByText(/Assigned Tables/)).toBeVisible();

      // 4. Waiter opening an admin URL is blocked (403 API & access error on /admin/setup)
      const waiterAdminApi = await waiterCtx.request.get(API_PATHS.STAFF_MEMBERS);
      expect(waiterAdminApi.status()).toBe(403);

      await waiterGuard.allowingStatuses([403], async () => {
        await waiterPage.goto("/admin/setup");
        await expect(waiterPage.locator(".alert-error").first()).toContainText(
          "Your role is not permitted for this action."
        );
      });

      // 5. Logout invalidates the session
      await waiterPage.goto("/staff/login");
      // Already signed-in session -> test logout via API + UI check
      const logoutRes = await waiterCtx.request.post(API_PATHS.STAFF_AUTH_LOGOUT, {
        headers: { "X-Requested-With": "fetch" },
      });
      expect(logoutRes.ok()).toBe(true);

      const meAfterLogout = await waiterCtx.request.get(API_PATHS.STAFF_AUTH_ME);
      expect(meAfterLogout.status()).toBe(401);

      const revokedSession = await queryE2eDb(async (client) => {
        const res = await client.query<{ revoked_at: Date | null }>(
          `SELECT revoked_at FROM staff_sessions WHERE staff_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [E2E_FIXTURE.staff.waiter.id]
        );
        return res.rows[0];
      });
      expect(revokedSession!.revoked_at).not.toBeNull();

      // 6. Kitchen OTP login -> /kitchen
      const kitchenPage = await kitchenCtx.newPage();
      const kitchenGuard = attachPageErrorGuard(kitchenPage);
      await kitchenPage.goto("/staff/login");
      await kitchenPage.getByLabel("Work Email").fill(E2E_FIXTURE.staff.kitchen.email);
      await kitchenPage.getByRole("button", { name: "Send 6-Digit Code" }).click();
      await expect(kitchenPage.locator(".alert-success")).toBeVisible();
      const kitchenCode = await fetchCapturedOtp(baseURL!, E2E_FIXTURE.staff.kitchen.email);
      await kitchenPage.getByLabel("Digit 1").fill(kitchenCode);
      await kitchenPage.getByRole("button", { name: "Verify & Sign In" }).click();
      await expect(kitchenPage.getByRole("heading", { name: "Signed In (kitchen)" })).toBeVisible();
      await kitchenPage.getByRole("link", { name: "Open Kitchen Queue" }).click();
      await expect(kitchenPage).toHaveURL(/\/kitchen/);

      // 7. Admin OTP login -> /admin/setup
      const adminPage = await adminCtx.newPage();
      const adminGuard = attachPageErrorGuard(adminPage);
      await adminPage.goto("/staff/login");
      await adminPage.getByLabel("Work Email").fill(E2E_FIXTURE.staff.admin.email);
      await adminPage.getByRole("button", { name: "Send 6-Digit Code" }).click();
      await expect(adminPage.locator(".alert-success")).toBeVisible();
      const adminCode = await fetchCapturedOtp(baseURL!, E2E_FIXTURE.staff.admin.email);
      await adminPage.getByLabel("Digit 1").fill(adminCode);
      await adminPage.getByRole("button", { name: "Verify & Sign In" }).click();
      await expect(adminPage.getByRole("heading", { name: "Signed In (admin)" })).toBeVisible();
      await adminPage.getByRole("link", { name: "Admin Staff Setup" }).click();
      await expect(adminPage).toHaveURL(/\/admin\/setup/);

      waiterGuard.assertNoUnexpectedErrors();
      kitchenGuard.assertNoUnexpectedErrors();
      adminGuard.assertNoUnexpectedErrors();
    } finally {
      await waiterCtx.close();
      await kitchenCtx.close();
      await adminCtx.close();
    }
  });
});
