import { test, expect } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createRoleContext, joinTableAsController } from "./helpers/auth.js";
import { getDbBillForSession, getDbMenuItems, queryE2eDb } from "./helpers/db.js";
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

async function createOrderAndPayCash(params: {
  diner: Awaited<ReturnType<typeof createRoleContext>>;
  waiter: Awaited<ReturnType<typeof createRoleContext>>;
  admin: Awaited<ReturnType<typeof createRoleContext>>;
  tableSessionId: string;
  menuItemId: string;
  keyPrefix: string;
}): Promise<string> {
  const addRes = await params.diner.request.post(API_PATHS.CART_ITEMS, {
    headers: { "X-Requested-With": "fetch" },
    data: { menuItemId: params.menuItemId, quantity: 1, expectedVersion: 0 },
  });
  expect(addRes.ok()).toBe(true);
  const cart = (await addRes.json()).cart;

  const subRes = await params.diner.request.post(API_PATHS.CART_SUBMIT, {
    headers: { "X-Requested-With": "fetch" },
    data: { expectedVersion: cart.version, idempotencyKey: `${params.keyPrefix}-sub` },
  });
  expect(subRes.ok()).toBe(true);
  const orderId = (await subRes.json()).order.id as string;

  const accRes = await params.waiter.request.post(
    `${API_PATHS.ORDERS_GUEST}/${orderId}/accept`,
    { headers: { "X-Requested-With": "fetch" } }
  );
  expect(accRes.ok()).toBe(true);

  const reqBillRes = await params.diner.request.post(API_PATHS.BILLING_REQUEST, {
    headers: { "X-Requested-With": "fetch" },
    data: {},
  });
  expect(reqBillRes.ok()).toBe(true);

  const cashIntentRes = await params.diner.request.post(API_PATHS.PAYMENTS_CASH_INTENT, {
    headers: { "X-Requested-With": "fetch" },
    data: { idempotencyKey: `${params.keyPrefix}-intent` },
  });
  expect(cashIntentRes.ok()).toBe(true);

  const bill = await getDbBillForSession(params.tableSessionId);
  expect(bill).not.toBeNull();

  const colRes = await params.waiter.request.post(
    `${API_PATHS.PAYMENTS_CASH_COLLECTED}/${bill!.id}/cash-collected`,
    { headers: { "X-Requested-With": "fetch" } }
  );
  expect(colRes.ok()).toBe(true);

  const verRes = await params.admin.request.post(
    `${API_PATHS.BILLING_ADMIN}/${bill!.id}/pay-cash`,
    {
      headers: { "X-Requested-With": "fetch" },
      data: { idempotencyKey: `${params.keyPrefix}-verify` },
    }
  );
  expect(verRes.ok()).toBe(true);
  return bill!.id;
}

test.describe("Loyalty Enrollment, Same-Day Rule, OTP Rate Limits & Redemption", () => {
  test.beforeEach(async () => {
    await resetAndSeedE2eDatabase();
  });

  test("enrolls at 2 stamps via captured OTP, enforces 60s/5-wrong/IP-device limits, same-day rule, OTP lookup, and 5-stamp redemption", async ({
    browser,
    baseURL,
  }) => {
    const diner1 = await createRoleContext(browser, "diner", baseURL);
    const lookupCtx = await createRoleContext(browser, "diner", baseURL);
    const waiter = await createRoleContext(browser, "waiter", baseURL);
    const admin = await createRoleContext(browser, "admin", baseURL);

    try {
      const phoneSuffix = String(Math.floor(100000000 + Math.random() * 899999999));
      const phone = `+91 9${phoneSuffix.slice(0, 4)} ${phoneSuffix.slice(4)}`;
      const email = `diner1-${phoneSuffix}@demo-bistro.test`;

      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: E2E_FIXTURE.tables.t1.joinCode,
        phone,
      });

      const dbMenu = await getDbMenuItems(E2E_FIXTURE.restaurantId);
      const alooBiryani = dbMenu.find((m) => m.nameEn === "Aloo Biryani")!;

      // 1. Pay first bill on Table T1
      const bill1Id = await createOrderAndPayCash({
        diner: diner1,
        waiter,
        admin,
        tableSessionId: E2E_FIXTURE.tables.t1.sessionId,
        menuItemId: alooBiryani.id,
        keyPrefix: "loyalty-b1",
      });

      // 2. Enrol with OTP on /loyalty (with cooldown & 5-wrong lockout checks)
      const loyaltyPage = await diner1.newPage();
      const loyaltyGuard = attachPageErrorGuard(loyaltyPage);

      await loyaltyGuard.allowingStatuses([401], async () => {
        const cardResP = loyaltyPage.waitForResponse((r) =>
          r.url().includes(API_PATHS.LOYALTY_CARD)
        );
        await loyaltyPage.goto("/loyalty");
        await cardResP;
        await loyaltyPage.waitForTimeout(100);
      });

      await loyaltyPage.getByRole("button", { name: "Enroll New Card" }).click();
      await loyaltyPage.getByLabel("Restaurant Slug").fill(E2E_FIXTURE.restaurantSlug);
      await loyaltyPage.getByLabel("Primary Phone Number").fill(phone);
      await loyaltyPage.getByLabel("Email Address (for one-time code)").fill(email);

      // Marketing consent checkbox is UNTICKED by default and optional
      await expect(loyaltyPage.getByTestId("loyalty-marketing-consent-checkbox")).not.toBeChecked();
      await expect(loyaltyPage.getByTestId("loyalty-marketing-consent-help")).toContainText(
        "Offers are sent only if you tick this, and you can opt out any time."
      );

      await loyaltyPage.getByRole("button", { name: "Send Email Verification Code" }).click();
      await expect(loyaltyPage.locator(".alert-success")).toContainText("Verification code sent");

      const code1 = await fetchCapturedOtp(baseURL!, email);
      expect(code1).toMatch(/^\d{6}$/);

      // Second request inside 60s is refused (429)
      await loyaltyGuard.allowingStatuses([429], async () => {
        await loyaltyPage.getByRole("button", { name: "Send Email Verification Code" }).click();
        await expect(loyaltyPage.locator(".alert-error")).toContainText("wait 60 seconds");
      });

      // 5 wrong OTP attempts invalidate challenge and persist wrong_attempts = 5
      const wrongCode = code1 === "000000" ? "111111" : "000000";
      await loyaltyGuard.allowingStatuses([401], async () => {
        for (let i = 1; i <= 5; i++) {
          await loyaltyPage.getByPlaceholder("6-digit OTP").fill(wrongCode);
          await loyaltyPage.getByRole("button", { name: "Verify Code" }).click();
          await expect(loyaltyPage.locator(".alert-error")).toBeVisible();
        }
        // Correct code from invalidated challenge is now refused
        await loyaltyPage.getByPlaceholder("6-digit OTP").fill(code1);
        await loyaltyPage.getByRole("button", { name: "Verify Code" }).click();
        await expect(loyaltyPage.locator(".alert-error")).toBeVisible();
      });

      const dbChallengeLocked = await queryE2eDb(async (client) => {
        const res = await client.query<{ wrong_attempts: number; invalidated_at: Date | null }>(
          `SELECT wrong_attempts, invalidated_at
           FROM otp_challenges
           WHERE purpose = 'loyalty_enroll' AND email_normalized = lower($1)
           ORDER BY created_at DESC LIMIT 1`,
          [email]
        );
        return res.rows[0];
      });
      expect(dbChallengeLocked!.wrong_attempts).toBe(5);
      expect(dbChallengeLocked!.invalidated_at).not.toBeNull();

      // Age challenge past 60s cooldown so guest can request a fresh OTP and complete enrollment
      const adminDb = await createE2eAdminClient();
      try {
        await adminDb.query(
          `UPDATE otp_challenges
           SET created_at = now() - interval '61 seconds'
           WHERE purpose = 'loyalty_enroll' AND email_normalized = lower($1)`,
          [email]
        );
      } finally {
        await adminDb.end();
      }

      await loyaltyPage.getByRole("button", { name: "Send Email Verification Code" }).click();
      await expect(loyaltyPage.locator(".alert-success")).toContainText("Verification code sent");
      const code2 = await fetchCapturedOtp(baseURL!, email);

      await loyaltyPage.getByPlaceholder("6-digit OTP").fill(code2);
      await loyaltyPage.getByRole("button", { name: "Verify Code" }).click();
      await expect(loyaltyPage.locator(".alert-success")).toContainText("Loyalty card created!");
      await expect(loyaltyPage.getByText("2 Stamps", { exact: true })).toBeVisible();
      await expect(loyaltyPage.getByTestId("loyalty-marketing-status")).toHaveText("Opted out");

      // Enrolling unticked leaves marketing_consents empty (no active consent)
      const consentAfterEnroll = await queryE2eDb(async (client) => {
        const res = await client.query<{ opted_in: boolean }>(
          `SELECT opted_in FROM marketing_consents`
        );
        return res.rows;
      });
      expect(consentAfterEnroll).toHaveLength(0);

      // Tick marketing consent from the unlocked card page -> records consent with timestamp, wording version, source
      await loyaltyPage.getByTestId("loyalty-card-marketing-checkbox").check();
      await loyaltyPage.getByTestId("loyalty-marketing-save-btn").click();
      await expect(loyaltyPage.getByTestId("loyalty-marketing-status")).toHaveText("Opted in");

      const consentAfterOptIn = await queryE2eDb(async (client) => {
        const res = await client.query<{
          opted_in: boolean;
          notice_version: string;
          source: string;
          withdrawn_at: Date | null;
        }>(
          `SELECT opted_in, notice_version, source, withdrawn_at
           FROM marketing_consents
           ORDER BY created_at DESC LIMIT 1`
        );
        return res.rows[0];
      });
      expect(consentAfterOptIn!.opted_in).toBe(true);
      expect(consentAfterOptIn!.notice_version).toBe("v1:loyalty_offers_and_updates");
      expect(consentAfterOptIn!.source).toBe("loyalty_card");
      expect(consentAfterOptIn!.withdrawn_at).toBeNull();

      // Untick marketing consent -> records withdrawal
      await loyaltyPage.getByTestId("loyalty-card-marketing-checkbox").uncheck();
      await loyaltyPage.getByTestId("loyalty-marketing-save-btn").click();
      await expect(loyaltyPage.getByTestId("loyalty-marketing-status")).toHaveText("Opted out");

      const consentAfterOptOut = await queryE2eDb(async (client) => {
        const res = await client.query<{
          opted_in: boolean;
          withdrawn_at: Date | null;
        }>(
          `SELECT opted_in, withdrawn_at
           FROM marketing_consents
           ORDER BY created_at DESC LIMIT 1`
        );
        return res.rows[0];
      });
      expect(consentAfterOptOut!.opted_in).toBe(false);
      expect(consentAfterOptOut!.withdrawn_at).not.toBeNull();

      // Nothing in loyalty depends on a Google review
      expect(await loyaltyPage.locator("body").innerText()).not.toMatch(/google\s+review/i);

      const dbCardAfterEnroll = await queryE2eDb(async (client) => {
        const res = await client.query<{ id: string; stamp_count: number; ledger_sum: number }>(
          `SELECT lc.id, lc.stamp_count,
                  COALESCE((SELECT SUM(delta)::int FROM stamp_ledger_entries WHERE loyalty_card_id = lc.id), 0) AS ledger_sum
           FROM loyalty_cards lc
           WHERE lc.verified_email = lower($1)`,
          [email]
        );
        return res.rows[0];
      });
      expect(dbCardAfterEnroll!.stamp_count).toBe(2);
      expect(dbCardAfterEnroll!.ledger_sum).toBe(2);

      // 3. First paid bill the same day (bill2) gives NO extra stamp (enrollment used today's slot -> stays 2)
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
      const newSess = (await openRes.json()).session as { id: string; joinCode: string };

      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: newSess.joinCode,
        phone,
      });

      const bill2Id = await createOrderAndPayCash({
        diner: diner1,
        waiter,
        admin,
        tableSessionId: newSess.id,
        menuItemId: alooBiryani.id,
        keyPrefix: "loyalty-b2",
      });

      const dbCardSameDay = await queryE2eDb(async (client) => {
        const res = await client.query<{ stamp_count: number; ledger_sum: number }>(
          `SELECT lc.stamp_count,
                  COALESCE((SELECT SUM(delta)::int FROM stamp_ledger_entries WHERE loyalty_card_id = lc.id), 0) AS ledger_sum
           FROM loyalty_cards lc WHERE lc.id = $1`,
          [dbCardAfterEnroll!.id]
        );
        return res.rows[0];
      });
      expect(dbCardSameDay!.stamp_count).toBe(2);
      expect(dbCardSameDay!.ledger_sum).toBe(2);

      // Simulate a later day by moving the enrollment ledger date to yesterday -> bill3 adds +1 (2 -> 3)
      const adminDbLaterDay = await createE2eAdminClient();
      try {
        await adminDbLaterDay.query(
          `UPDATE stamp_ledger_entries
           SET earned_date = CURRENT_DATE - 1
           WHERE loyalty_card_id = $1 AND entry_type = 'enroll'`,
          [dbCardAfterEnroll!.id]
        );
      } finally {
        await adminDbLaterDay.end();
      }

      const cleanRes2 = await waiter.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/mark-clean`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(cleanRes2.ok()).toBe(true);

      const openRes2 = await waiter.request.post(
        `${API_PATHS.WAITER_TABLES}/${E2E_FIXTURE.tables.t1.id}/open-session`,
        { headers: { "X-Requested-With": "fetch" } }
      );
      expect(openRes2.ok()).toBe(true);
      const newSess2 = (await openRes2.json()).session as { id: string; joinCode: string };

      await joinTableAsController(diner1, {
        qrToken: E2E_FIXTURE.tables.t1.qrToken,
        joinCode: newSess2.joinCode,
        phone,
      });

      await createOrderAndPayCash({
        diner: diner1,
        waiter,
        admin,
        tableSessionId: newSess2.id,
        menuItemId: alooBiryani.id,
        keyPrefix: "loyalty-b3",
      });

      const dbCardNextDay = await queryE2eDb(async (client) => {
        const res = await client.query<{ stamp_count: number; ledger_sum: number }>(
          `SELECT lc.stamp_count,
                  COALESCE((SELECT SUM(delta)::int FROM stamp_ledger_entries WHERE loyalty_card_id = lc.id), 0) AS ledger_sum
           FROM loyalty_cards lc WHERE lc.id = $1`,
          [dbCardAfterEnroll!.id]
        );
        return res.rows[0];
      });
      expect(dbCardNextDay!.stamp_count).toBe(3);
      expect(dbCardNextDay!.ledger_sum).toBe(3);

      // 4. Card lookup in a fresh context requires an OTP
      const unauthCardRes = await lookupCtx.request.get(API_PATHS.LOYALTY_CARD);
      expect(unauthCardRes.status()).toBe(401);

      const lookupPage = await lookupCtx.newPage();
      const lookupGuard = attachPageErrorGuard(lookupPage);
      await lookupGuard.allowingStatuses([401], async () => {
        const cardResP = lookupPage.waitForResponse((r) =>
          r.url().includes(API_PATHS.LOYALTY_CARD)
        );
        await lookupPage.goto("/loyalty");
        await cardResP;
        await lookupPage.waitForTimeout(100);
      });

      const adminDbLookup = await createE2eAdminClient();
      try {
        await adminDbLookup.query(
          `UPDATE otp_challenges
           SET created_at = now() - interval '61 seconds'
           WHERE purpose IN ('loyalty_enroll', 'loyalty_access')`
        );
      } finally {
        await adminDbLookup.end();
      }

      await lookupPage.getByLabel("Restaurant Slug").fill(E2E_FIXTURE.restaurantSlug);
      await lookupPage.getByLabel("Primary Phone Number").fill(phone);
      await lookupPage.getByLabel("Email Address (for one-time code)").fill(email);
      await lookupPage.getByRole("button", { name: "Send Email Verification Code" }).click();
      await expect(lookupPage.locator(".alert-success")).toContainText("Verification code sent");

      const lookupCode = await fetchCapturedOtp(baseURL!, email);
      await lookupPage.getByPlaceholder("6-digit OTP").fill(lookupCode);
      await lookupPage.getByRole("button", { name: "Verify Code" }).click();
      await expect(lookupPage.getByText("3 Stamps", { exact: true })).toBeVisible();

      // 5. 5-stamp redemption refused below 5 stamps, succeeds at >= 5 and subtracts 5
      await expect(
        lookupPage.getByRole("button", { name: "Redeem 5-Stamp Reward" })
      ).toBeDisabled();
      const earlyRedeem = await lookupCtx.request.post(API_PATHS.LOYALTY_REDEEM, {
        headers: { "X-Requested-With": "fetch" },
        data: { billId: bill1Id, rewardTier: "5_stamp", idempotencyKey: "early-redeem" },
      });
      expect(earlyRedeem.status()).toBe(409);

      // Set stamp_count = 6 with matching +3 opening_balance ledger entry, then verify redemption subtracts 5 (6 -> 1)
      const adminDb2 = await createE2eAdminClient();
      try {
        await adminDb2.query(
          `INSERT INTO stamp_ledger_entries (
             restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type
           )
           SELECT restaurant_id, id, primary_diner_id, NULL, CURRENT_DATE - 2, 3, 'opening_balance'
           FROM loyalty_cards WHERE id = $1`,
          [dbCardAfterEnroll!.id]
        );
        await adminDb2.query(`UPDATE loyalty_cards SET stamp_count = 6 WHERE id = $1`, [
          dbCardAfterEnroll!.id,
        ]);
      } finally {
        await adminDb2.end();
      }

      await lookupPage.reload();
      await expect(lookupPage.getByText("6 Stamps", { exact: true })).toBeVisible();
      await lookupPage.getByPlaceholder("Bill ID for redemption").fill(bill2Id);
      await lookupPage.getByRole("button", { name: "Redeem 5-Stamp Reward" }).click();
      await expect(lookupPage.locator(".alert-success")).toContainText("Redeemed 5_stamp reward");
      await expect(lookupPage.getByText("1 Stamps", { exact: true })).toBeVisible();

      const dbCardAfterRedeem = await queryE2eDb(async (client) => {
        const cardRes = await client.query<{ stamp_count: number; ledger_sum: number }>(
          `SELECT lc.stamp_count,
                  COALESCE((SELECT SUM(delta)::int FROM stamp_ledger_entries WHERE loyalty_card_id = lc.id), 0) AS ledger_sum
           FROM loyalty_cards lc WHERE lc.id = $1`,
          [dbCardAfterEnroll!.id]
        );
        const redRes = await client.query<{ reward_tier: string }>(
          `SELECT reward_tier FROM reward_redemptions WHERE loyalty_card_id = $1`,
          [dbCardAfterEnroll!.id]
        );
        return {
          stampCount: cardRes.rows[0]!.stamp_count,
          ledgerSum: cardRes.rows[0]!.ledger_sum,
          redemptions: redRes.rows,
        };
      });
      expect(dbCardAfterRedeem.stampCount).toBe(1);
      expect(dbCardAfterRedeem.ledgerSum).toBe(1);
      expect(dbCardAfterRedeem.redemptions).toHaveLength(1);
      expect(dbCardAfterRedeem.redemptions[0].reward_tier).toBe("5_stamp");

      // 6. Per-IP / per-device OTP rate limit (MAX_SENDS_IP_15M / MAX_SENDS_DEVICE_15M)
      const adminDb3 = await createE2eAdminClient();
      try {
        await adminDb3.query(
          `UPDATE otp_challenges
           SET created_at = now() - interval '61 seconds'
           WHERE purpose IN ('loyalty_enroll', 'loyalty_access')`
        );
        // Insert additional recent challenges sharing the same ip_hash to hit MAX_SENDS_IP_15M (15)
        await adminDb3.query(
          `INSERT INTO otp_challenges (
             restaurant_id, purpose, primary_diner_id, email_normalized,
             code_hmac, expires_at, ip_hash, device_hash, created_at
           )
           SELECT restaurant_id, purpose, primary_diner_id, email_normalized,
                  'dummy-hmac-' || g, now() + interval '10 minutes', ip_hash, device_hash, now() - interval '2 minutes'
           FROM otp_challenges, generate_series(1, 15) AS g
           WHERE purpose IN ('loyalty_enroll', 'loyalty_access')
           LIMIT 15`
        );
      } finally {
        await adminDb3.end();
      }

      const ipLimitRes = await lookupCtx.request.post(API_PATHS.LOYALTY_OTP_REQUEST, {
        headers: { "X-Requested-With": "fetch" },
        data: { restaurantSlug: E2E_FIXTURE.restaurantSlug, phone, email, purpose: "access" },
      });
      expect(ipLimitRes.status()).toBe(429);

      loyaltyGuard.assertNoUnexpectedErrors();
      lookupGuard.assertNoUnexpectedErrors();
    } finally {
      await diner1.close();
      await lookupCtx.close();
      await waiter.close();
      await admin.close();
    }
  });
});
