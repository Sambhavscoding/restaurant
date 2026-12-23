import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext } from "./helpers/auth.js";
import { queryE2eDb } from "./helpers/db.js";

async function queryRows<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  return queryE2eDb(async (client) => (await client.query<T>(sql, params)).rows);
}
import { attachPageErrorGuard } from "./helpers/network-guard.js";
import { E2E_FIXTURE, resetAndSeedE2eDatabase } from "./helpers/seed-e2e.js";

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

test.describe("Staff Management", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("admin adds waiter, duplicate emails refused, role limits enforced, deactivation revokes session & OTP, last admin protected, and audit events recorded", async ({
    browser,
    baseURL,
  }) => {
    const adminCtx = await createRoleContext(browser, "admin", baseURL);
    const waiterCtx = await createRoleContext(browser, "waiter", baseURL);
    const newWaiterCtx = await createRoleContext(browser, "diner", baseURL);

    try {
      const adminPage = await adminCtx.newPage();
      const adminGuard = attachPageErrorGuard(adminPage);
      await adminPage.goto("/admin/setup");
      await expect(adminPage.getByRole("heading", { name: "Provision Staff Member" })).toBeVisible();

      // 1. Admin adds a waiter via UI
      const staffTag = String(Math.floor(100000 + Math.random() * 899999));
      const newWaiterEmail = `new-waiter-${staffTag}@demo-bistro.test`;
      await adminPage.getByLabel("Email").fill(newWaiterEmail);
      await adminPage.getByLabel("Display Name").fill("Kabir Waiter");
      await adminPage.getByLabel("Role").selectOption("waiter");
      await adminPage.getByRole("button", { name: "Add Staff Account" }).click();

      const newWaiterRow = adminPage.locator("tr", { hasText: newWaiterEmail });
      await expect(newWaiterRow).toBeVisible();
      await expect(newWaiterRow.getByText("Kabir Waiter")).toBeVisible();
      await expect(newWaiterRow.getByText("Active", { exact: true })).toBeVisible();

      const dbCreatedRows = await queryRows<{
        id: string;
        role: string;
        is_active: boolean;
      }>(
        `SELECT id, role, is_active
         FROM staff_memberships
         WHERE restaurant_id = $1 AND email = $2`,
        [E2E_FIXTURE.restaurantId, newWaiterEmail]
      );
      expect(dbCreatedRows).toHaveLength(1);
      expect(dbCreatedRows[0].role).toBe("waiter");
      expect(dbCreatedRows[0].is_active).toBe(true);
      const newWaiterId = dbCreatedRows[0].id;

      const createdAudit = await queryRows<{ action: string; actor_id: string }>(
        `SELECT action, actor_id
         FROM audit_events
         WHERE restaurant_id = $1 AND target_type = 'staff_membership' AND target_id = $2`,
        [E2E_FIXTURE.restaurantId, newWaiterId]
      );
      expect(createdAudit).toEqual([{ action: "staff.created", actor_id: E2E_FIXTURE.staff.admin.id }]);

      // 2. Duplicate emails (case and spaces) refused
      await adminGuard.allowingStatuses([409], async () => {
        await adminPage.getByLabel("Email").fill(newWaiterEmail.toUpperCase());
        await adminPage.getByLabel("Display Name").fill("Kabir Duplicate");
        await adminPage.getByRole("button", { name: "Add Staff Account" }).click();
        await expect(
          adminPage.getByText("A staff member with this email already exists.")
        ).toBeVisible();
      });

      const dupApiRes = await adminCtx.request.post(API_PATHS.STAFF_MEMBERS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          email: `  ${newWaiterEmail.toUpperCase()}  `,
          displayName: "Kabir Spaces",
          role: "waiter",
        },
      });
      expect(dupApiRes.status()).toBe(409);

      const dbDupCount = await queryRows<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM staff_memberships
         WHERE restaurant_id = $1 AND lower(email) = $2`,
        [E2E_FIXTURE.restaurantId, newWaiterEmail]
      );
      expect(Number(dbDupCount[0].cnt)).toBe(1);

      // 3. Role limits enforced (invalid role rejected; non-admin staff cannot manage staff)
      const invalidRoleRes = await adminCtx.request.post(API_PATHS.STAFF_MEMBERS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          email: "owner@demo-bistro.test",
          displayName: "Fake Owner",
          role: "owner",
        },
      });
      expect(invalidRoleRes.status()).toBe(400);

      const waiterListRes = await waiterCtx.request.get(API_PATHS.STAFF_MEMBERS);
      expect(waiterListRes.status()).toBe(403);

      const waiterCreateRes = await waiterCtx.request.post(API_PATHS.STAFF_MEMBERS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          email: "unauth@demo-bistro.test",
          displayName: "Unauthorized",
          role: "waiter",
        },
      });
      expect(waiterCreateRes.status()).toBe(403);

      // 4. New waiter logs in with OTP, then admin deactivates them -> session stops working at once
      const reqOtpRes = await newWaiterCtx.request.post(API_PATHS.STAFF_AUTH_REQUEST_OTP, {
        headers: { "X-Requested-With": "fetch" },
        data: { email: newWaiterEmail },
      });
      expect(reqOtpRes.ok()).toBe(true);
      const waiterOtp = await fetchCapturedOtp(baseURL!, newWaiterEmail);

      const verifyRes = await newWaiterCtx.request.post(API_PATHS.STAFF_AUTH_VERIFY_OTP, {
        headers: { "X-Requested-With": "fetch" },
        data: { email: newWaiterEmail, code: waiterOtp },
      });
      expect(verifyRes.ok()).toBe(true);

      const newWaiterPage = await newWaiterCtx.newPage();
      const newWaiterGuard = attachPageErrorGuard(newWaiterPage);
      await newWaiterPage.goto("/waiter/orders");
      await expect(newWaiterPage.getByRole("heading", { name: "Orders & Requests" })).toBeVisible();

      // Also provision a second temp staff member with an unused OTP to prove OTP becomes unusable on removal
      const tempKitchenEmail = "temp-kitchen@demo-bistro.test";
      const tempCreateRes = await adminCtx.request.post(API_PATHS.STAFF_MEMBERS, {
        headers: { "X-Requested-With": "fetch" },
        data: {
          email: tempKitchenEmail,
          displayName: "Temp Kitchen",
          role: "kitchen",
        },
      });
      expect(tempCreateRes.status()).toBe(201);
      const tempKitchenId = ((await tempCreateRes.json()) as { member: { id: string } }).member.id;

      const tempOtpReq = await newWaiterCtx.request.post(API_PATHS.STAFF_AUTH_REQUEST_OTP, {
        headers: { "X-Requested-With": "fetch" },
        data: { email: tempKitchenEmail },
      });
      expect(tempOtpReq.ok()).toBe(true);
      const tempUnusedOtp = await fetchCapturedOtp(baseURL!, tempKitchenEmail);

      // Admin deactivates Kabir Waiter via UI and Temp Kitchen via API
      await adminPage.reload();
      const waiterRowAfterReload = adminPage.locator("tr", { hasText: newWaiterEmail });
      await waiterRowAfterReload.getByRole("button", { name: "Deactivate" }).click();
      await expect(waiterRowAfterReload.getByText("Deactivated", { exact: true })).toBeVisible();

      const tempDeactivateRes = await adminCtx.request.post(
        `${API_PATHS.STAFF_MEMBERS}/${tempKitchenId}/deactivate`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(tempDeactivateRes.ok()).toBe(true);

      // Session stops working at once
      const meAfterRemove = await newWaiterCtx.request.get(API_PATHS.STAFF_AUTH_ME);
      expect(meAfterRemove.status()).toBe(401);

      await newWaiterGuard.allowingStatuses([401], async () => {
        await newWaiterPage.reload();
        await expect(newWaiterPage.getByText("Please sign in again.")).toBeVisible();
      });

      // Unused OTP for removed staff is now unusable
      const verifyRemovedOtp = await newWaiterCtx.request.post(API_PATHS.STAFF_AUTH_VERIFY_OTP, {
        headers: { "X-Requested-With": "fetch" },
        data: { email: tempKitchenEmail, code: tempUnusedOtp },
      });
      expect(verifyRemovedOtp.status()).toBe(401);

      // DB confirms deactivated state, revoked sessions, and audit events
      const dbAfterDeactivate = await queryRows<{
        is_active: boolean;
        deactivated_at: string | null;
      }>(
        `SELECT is_active, deactivated_at::text
         FROM staff_memberships
         WHERE id = $1`,
        [newWaiterId]
      );
      expect(dbAfterDeactivate[0].is_active).toBe(false);
      expect(dbAfterDeactivate[0].deactivated_at).not.toBeNull();

      const dbSessions = await queryRows<{ revoked_at: string | null }>(
        `SELECT revoked_at::text FROM staff_sessions WHERE staff_id = $1`,
        [newWaiterId]
      );
      expect(dbSessions.length).toBeGreaterThan(0);
      expect(dbSessions.every((s) => s.revoked_at !== null)).toBe(true);

      const deactivatedAudit = await queryRows<{ action: string; actor_id: string }>(
        `SELECT action, actor_id
         FROM audit_events
         WHERE restaurant_id = $1 AND target_type = 'staff_membership' AND target_id = $2
         ORDER BY created_at ASC`,
        [E2E_FIXTURE.restaurantId, newWaiterId]
      );
      expect(deactivatedAudit.map((a) => a.action).sort()).toEqual([
        "staff.created",
        "staff.deactivated",
      ]);

      // 5. Last owner (sole active admin) cannot be removed or demoted
      const activeAdmins = await queryRows<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM staff_memberships
         WHERE restaurant_id = $1 AND role = 'admin' AND is_active = true`,
        [E2E_FIXTURE.restaurantId]
      );
      expect(Number(activeAdmins[0].cnt)).toBe(1);

      const adminRow = adminPage.locator("tr", { hasText: E2E_FIXTURE.staff.admin.email });
      await expect(adminRow).toBeVisible();
      // No demote/role-change button exists in UI
      await expect(adminRow.getByRole("button")).toHaveCount(1);
      await adminGuard.allowingStatuses([400], async () => {
        await adminRow.getByRole("button", { name: "Deactivate" }).click();
        await expect(
          adminPage.getByText("Admins cannot deactivate their own account.")
        ).toBeVisible();
      });

      const dbAdminStillActive = await queryRows<{ is_active: boolean; role: string }>(
        `SELECT is_active, role FROM staff_memberships WHERE id = $1`,
        [E2E_FIXTURE.staff.admin.id]
      );
      expect(dbAdminStillActive[0]).toEqual({ is_active: true, role: "admin" });

      adminGuard.assertNoUnexpectedErrors();
      newWaiterGuard.assertNoUnexpectedErrors();
    } finally {
      await adminCtx.close();
      await waiterCtx.close();
      await newWaiterCtx.close();
    }
  });
});
