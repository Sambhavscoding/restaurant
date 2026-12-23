import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { GUEST_SESSION_COOKIE_NAME } from "../../middleware/guest-auth.middleware.js";
import {
  hasActiveMarketingConsent,
  LoyaltyService,
  LoyaltyServiceError,
} from "./loyalty.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_1 = "22221111-2222-4222-8222-222222222221";
const SESSION_2 = "22222222-2222-4222-8222-222222222222";
const DINER_1 = "dddd1111-dddd-4ddd-8ddd-dddddddddddd";
const BILL_1 = "bbbb1111-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
const BILL_2 = "bbbb2222-bbbb-4bbb-8bbb-bbbbbbbbbbb2";
const CARD_1 = "cccc1111-cccc-4ccc-8ccc-ccccccccccc1";

function createLoyaltyMemoryPool() {
  const diners = new Map<string, { id: string; phone_hash: string; phone_last4: string }>();
  const offers = new Map<string, { bill_id: string; outcome: string }>();
  const ratings = new Map<string, { score: number; privateFeedback: string | null }>();
  const challenges: Array<{
    id: string;
    primary_diner_id: string;
    email_normalized: string;
    purpose: "loyalty_enroll" | "loyalty_access";
    bill_id: string | null;
    code_hmac: string;
    wrong_attempts: number;
    expires_at: Date;
    consumed_at: Date | null;
    invalidated_at: Date | null;
    ip_hash: string;
    device_hash: string;
    created_at: Date;
  }> = [];
  const cards = new Map<
    string,
    {
      id: string;
      restaurant_id: string;
      primary_diner_id: string;
      verified_email: string;
      stamp_count: number;
      created_at: Date;
    }
  >();
  const ledger: Array<{
    id: string;
    loyalty_card_id: string;
    primary_diner_id: string;
    bill_id: string;
    earned_date: string;
    delta: number;
    created_at: Date;
  }> = [];
  const redemptions: Array<{
    id: string;
    loyalty_card_id: string;
    bill_id: string;
    reward_tier: "5_stamp" | "10_stamp";
    idempotency_key: string;
    redeemed_at: Date;
  }> = [];
  const paidBills = new Map<
    string,
    { id: string; restaurant_id: string; table_session_id: string; status: string; primary_diner_id: string | null }
  >([
    [BILL_1, { id: BILL_1, restaurant_id: REST_ID, table_session_id: SESSION_1, status: "paid", primary_diner_id: DINER_1 }],
    [BILL_2, { id: BILL_2, restaurant_id: REST_ID, table_session_id: SESSION_2, status: "paid", primary_diner_id: DINER_1 }],
  ]);
  let currentTenant = REST_ID;
  let seq = 0;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("set_config('app.current_restaurant_id'")) {
        currentTenant = String(params?.[0] ?? "");
        return { rows: [] };
      }

      if (sql.includes("UPDATE bills") && sql.includes("SET loyalty_offer_outcome =")) {
        const [billId, outcome, primaryDinerId] = params as [string, string, string];
        const bill = paidBills.get(billId);
        if (
          !bill ||
          bill.restaurant_id !== currentTenant ||
          bill.primary_diner_id !== primaryDinerId
        ) {
          return { rows: [] };
        }
        const existing = offers.get(billId);
        if (!existing || existing.outcome === "offered") {
          offers.set(billId, { bill_id: billId, outcome });
          return { rows: [{ loyalty_offer_outcome: outcome }] };
        }
        return { rows: [] };
      }
      if (
        sql.includes("loyalty_offer_outcome") &&
        sql.includes("FROM bills") &&
        sql.includes("WHERE bills.id = $1")
      ) {
        const [billId, primaryDinerId] = params as [string, string];
        const bill = paidBills.get(billId);
        if (
          !bill ||
          bill.restaurant_id !== currentTenant ||
          bill.primary_diner_id !== primaryDinerId
        ) {
          return { rows: [] };
        }
        return { rows: [{ loyalty_offer_outcome: offers.get(billId)?.outcome ?? null }] };
      }

      if (sql.includes("UPDATE bills") && sql.includes("SET rating_score =")) {
        const [billId, score, feedback, tableSessionId] = params as [
          string,
          number,
          string | null,
          string,
        ];
        const bill = paidBills.get(billId);
        if (
          !bill ||
          bill.restaurant_id !== currentTenant ||
          bill.table_session_id !== tableSessionId ||
          ratings.has(billId)
        ) {
          return { rows: [] };
        }
        ratings.set(billId, { score, privateFeedback: feedback });
        return { rows: [{ rating_score: score }] };
      }
      if (sql.includes("SELECT rating_score FROM bills")) {
        const [billId, tableSessionId] = params as [string, string];
        const bill = paidBills.get(billId);
        if (
          !bill ||
          bill.restaurant_id !== currentTenant ||
          bill.table_session_id !== tableSessionId
        ) {
          return { rows: [] };
        }
        return { rows: [{ rating_score: ratings.get(billId)?.score ?? null }] };
      }

      if (sql.includes("INSERT INTO primary_diners")) {
        const [, phoneHash, last4] = params as [string, string, string];
        let existing = [...diners.values()].find((d) => d.phone_hash === phoneHash);
        if (!existing) {
          const newId =
            diners.size === 0
              ? DINER_1
              : `dddd1111-dddd-4ddd-8ddd-${String(diners.size + 1).padStart(12, "0")}`;
          existing = { id: newId, phone_hash: phoneHash, phone_last4: last4 };
          diners.set(existing.id, existing);
        }
        return { rows: [{ id: existing.id }] };
      }

      if (sql.includes("SELECT id FROM primary_diners WHERE phone_hash = $1")) {
        const phoneHash = String(params?.[0] ?? "");
        const d = [...diners.values()].find((x) => x.phone_hash === phoneHash);
        return { rows: d ? [{ id: d.id }] : [] };
      }

      if (sql.includes("SELECT id, verified_email FROM loyalty_cards")) {
        const dinerId = String(params?.[0] ?? "");
        const c = [...cards.values()].find((x) => x.primary_diner_id === dinerId);
        return { rows: c ? [{ id: c.id, verified_email: c.verified_email }] : [] };
      }

      if (sql.includes("SELECT * FROM loyalty_cards WHERE primary_diner_id = $1")) {
        const dinerId = String(params?.[0] ?? "");
        const c = [...cards.values()].find((x) => x.primary_diner_id === dinerId);
        return { rows: c ? [c] : [] };
      }

      if (sql.includes("SELECT * FROM loyalty_cards WHERE id = $1")) {
        const id = String(params?.[0] ?? "");
        const c = cards.get(id);
        return { rows: c ? [c] : [] };
      }

      if (sql.includes("SELECT id FROM loyalty_cards WHERE primary_diner_id = $1 FOR UPDATE")) {
        const dinerId = String(params?.[0] ?? "");
        const c = [...cards.values()].find((x) => x.primary_diner_id === dinerId);
        return { rows: c ? [{ id: c.id }] : [] };
      }

      if (sql.includes("FROM otp_challenges") && sql.includes("COUNT(*)")) {
        const [dinerId, ipHash, deviceHash] = params as [string, string, string];
        const now = Date.now();
        const dinerChallenges = challenges.filter((c) => c.primary_diner_id === dinerId);
        const recent15m = dinerChallenges.filter(
          (c) => now - c.created_at.getTime() < 15 * 60_000
        ).length;
        const recent24h = dinerChallenges.filter(
          (c) => now - c.created_at.getTime() < 24 * 3600_000
        ).length;
        const ip15m = challenges.filter(
          (c) => c.ip_hash === ipHash && now - c.created_at.getTime() < 15 * 60_000
        ).length;
        const device15m = challenges.filter(
          (c) => c.device_hash === deviceHash && now - c.created_at.getTime() < 15 * 60_000
        ).length;
        const last = dinerChallenges[dinerChallenges.length - 1];
        const secondsSinceLast = last ? String((now - last.created_at.getTime()) / 1000) : null;
        return {
          rows: [
            {
              recent_15m: String(recent15m),
              recent_24h: String(recent24h),
              ip_15m: String(ip15m),
              device_15m: String(device15m),
              seconds_since_last: secondsSinceLast,
            },
          ],
        };
      }

      if (sql.includes("UPDATE otp_challenges") && sql.includes("SET invalidated_at = now()")) {
        const [purpose, dinerId] = params as ["loyalty_enroll" | "loyalty_access", string];
        for (const c of challenges) {
          if (
            c.purpose === purpose &&
            c.primary_diner_id === dinerId &&
            !c.consumed_at &&
            !c.invalidated_at
          ) {
            c.invalidated_at = new Date();
          }
        }
        return { rows: [] };
      }

      if (sql.includes("INSERT INTO otp_challenges")) {
        const [
          ,
          purpose,
          primary_diner_id,
          email_normalized,
          bill_id,
          code_hmac,
          expires_at,
          ip_hash,
          device_hash,
        ] = params as [
          string,
          "loyalty_enroll" | "loyalty_access",
          string,
          string,
          string | null,
          string,
          Date,
          string,
          string,
        ];
        challenges.push({
          id: `ch-${++seq}`,
          primary_diner_id,
          email_normalized,
          purpose,
          bill_id,
          code_hmac,
          wrong_attempts: 0,
          expires_at,
          consumed_at: null,
          invalidated_at: null,
          ip_hash,
          device_hash,
          created_at: new Date(),
        });
        return { rows: [] };
      }

      if (sql.includes("FROM otp_challenges")) {
        const [purpose, dinerId] = params as [string, string];
        const ch = [...challenges]
          .reverse()
          .find(
            (c) =>
              c.primary_diner_id === dinerId &&
              c.purpose === purpose &&
              !c.consumed_at &&
              !c.invalidated_at
          );
        return { rows: ch ? [ch] : [] };
      }

      if (sql.includes("UPDATE otp_challenges") && sql.includes("SET wrong_attempts")) {
        const id = String(params?.[0] ?? "");
        const nextAttempts = Number(params?.[2] ?? 0);
        const invalidate = Boolean(params?.[3]);
        const ch = challenges.find((c) => c.id === id)!;
        ch.wrong_attempts = nextAttempts;
        if (invalidate) ch.invalidated_at = new Date();
        return { rows: [] };
      }

      if (sql.includes("UPDATE otp_challenges SET consumed_at")) {
        const id = String(params?.[0] ?? "");
        const ch = challenges.find((c) => c.id === id)!;
        ch.consumed_at = new Date();
        return { rows: [] };
      }

      if (sql.includes("INSERT INTO loyalty_cards")) {
        const [restaurant_id, primary_diner_id, verified_email] = params as [string, string, string];
        const existing = [...cards.values()].find((x) => x.primary_diner_id === primary_diner_id);
        if (!existing) {
          cards.set(CARD_1, {
            id: CARD_1,
            restaurant_id,
            primary_diner_id,
            verified_email,
            stamp_count: 5,
            created_at: new Date(),
          });
        }
        return { rows: [] };
      }

      if (
        sql.includes("SELECT b.id") &&
        sql.includes("FROM bills b") &&
        sql.includes("AND ts.primary_diner_id = $3")
      ) {
        const [restaurantId, billId, primaryDinerId] = params as [string, string, string];
        const b = paidBills.get(billId);
        if (
          !b ||
          b.restaurant_id !== restaurantId ||
          b.primary_diner_id !== primaryDinerId
        ) {
          return { rows: [] };
        }
        return { rows: [{ id: b.id }] };
      }

      if (sql.includes("FROM bills b") && sql.includes("JOIN table_sessions ts")) {
        const billId = String(params?.[0] ?? "");
        const b = paidBills.get(billId);
        return { rows: b ? [b] : [] };
      }

      if (sql.includes("INSERT INTO stamp_ledger_entries")) {
        const [, loyalty_card_id, primary_diner_id, bill_id] = params as [
          string,
          string,
          string,
          string,
        ];
        const today = new Date().toISOString().slice(0, 10);
        const dup = ledger.find(
          (l) => l.primary_diner_id === primary_diner_id && l.earned_date === today
        );
        if (dup) return { rows: [] };
        const entry = {
          id: `led-${++seq}`,
          loyalty_card_id,
          primary_diner_id,
          bill_id,
          earned_date: today,
          delta: 1,
          created_at: new Date(),
        };
        ledger.push(entry);
        return { rows: [{ id: entry.id }] };
      }

      if (sql.includes("SET stamp_count = stamp_count + 1")) {
        const cardId = String(params?.[0] ?? "");
        cards.get(cardId)!.stamp_count += 1;
        return { rows: [] };
      }

      if (sql.includes("SET stamp_count = stamp_count - $2")) {
        const [cardId, cost] = params as [string, number];
        const c = cards.get(cardId)!;
        c.stamp_count -= cost;
        return { rows: [c] };
      }

      if (sql.includes("FROM reward_redemptions") && sql.includes("idempotency_key = $2")) {
        const [cardId, key] = params as [string, string];
        const r = redemptions.find((x) => x.loyalty_card_id === cardId && x.idempotency_key === key);
        return { rows: r ? [{ id: r.id }] : [] };
      }

      if (sql.includes("INSERT INTO reward_redemptions")) {
        const [, loyalty_card_id, bill_id, reward_tier, idempotency_key] = params as [
          string,
          string,
          string,
          "5_stamp" | "10_stamp",
          string,
        ];
        redemptions.push({
          id: `red-${++seq}`,
          loyalty_card_id,
          bill_id,
          reward_tier,
          idempotency_key,
          redeemed_at: new Date(),
        });
        return { rows: [] };
      }

      if (sql.includes("FROM stamp_ledger_entries") && sql.includes("WHERE loyalty_card_id")) {
        const cardId = String(params?.[0] ?? "");
        return { rows: ledger.filter((l) => l.loyalty_card_id === cardId) };
      }

      if (sql.includes("FROM reward_redemptions") && sql.includes("WHERE loyalty_card_id")) {
        const cardId = String(params?.[0] ?? "");
        return { rows: redemptions.filter((r) => r.loyalty_card_id === cardId) };
      }

      if (sql.includes("GROUP BY loyalty_offer_outcome")) {
        const counts = new Map<string, number>();
        for (const o of offers.values()) {
          counts.set(o.outcome, (counts.get(o.outcome) ?? 0) + 1);
        }
        return { rows: [...counts.entries()].map(([outcome, cnt]) => ({ outcome, cnt })) };
      }

      if (sql.includes("SELECT COUNT(*)::int AS cnt FROM loyalty_cards")) {
        return { rows: [{ cnt: cards.size }] };
      }
      if (sql.includes("returns_60d")) {
        return { rows: [{ cnt: 1 }] };
      }
      if (sql.includes("SELECT COUNT(*)::int AS cnt FROM stamp_ledger_entries")) {
        return { rows: [{ cnt: ledger.length }] };
      }
      if (sql.includes("SELECT COUNT(*)::int AS cnt FROM reward_redemptions")) {
        return { rows: [{ cnt: redemptions.length }] };
      }
      if (sql.includes("FROM orders WHERE status = 'Served'")) {
        return { rows: [{ cnt: 3 }] };
      }
      if (sql.includes("WHERE rating_score IS NOT NULL")) {
        const scores = [...ratings.values()].map((r) => r.score);
        if (scores.length === 0) return { rows: [{ cnt: 0, avg_score: null }] };
        const avg = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2);
        return { rows: [{ cnt: scores.length, avg_score: avg }] };
      }

      return { rows: [] };
    },
    release: () => {},
  };

  const pool = {
    connect: async () => client,
    query: async (sql: string) => {
      if (sql.includes("lookup_restaurant_by_slug")) {
        return { rows: [{ restaurant_id: REST_ID, restaurant_name: "Bistro Demo" }] };
      }
      return { rows: [] };
    },
  };

  return { pool, cards, challenges };
}

test("LoyaltyService handles offer decline -> later-visit email OTP enroll, daily stamp cap, idempotent redemption, and observational pilot report", async () => {
  const { pool, cards } = createLoyaltyMemoryPool();
  const sentCodes: string[] = [];
  const service = new LoyaltyService(
    pool as never,
    {
      sendStaffOtpEmail: async (payload) => {
        sentCodes.push(payload.code);
      },
    },
    "test-otp-secret",
    "test-phone-secret"
  );

  // 1. Customer declines offer on first visit (idempotent repeat, rejects conflicting change)
  const declined = await service.recordOfferOutcome({
    restaurantId: REST_ID,
    primaryDinerId: DINER_1,
    billId: BILL_1,
    outcome: "declined",
  });
  assert.equal(declined.outcome, "declined");
  const declinedAgain = await service.recordOfferOutcome({
    restaurantId: REST_ID,
    primaryDinerId: DINER_1,
    billId: BILL_1,
    outcome: "declined",
  });
  assert.equal(declinedAgain.outcome, "declined");
  await assert.rejects(
    () =>
      service.recordOfferOutcome({
        restaurantId: REST_ID,
        primaryDinerId: DINER_1,
        billId: BILL_1,
        outcome: "accepted",
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.code === "OFFER_ALREADY_DECIDED"
  );
  // Second bill accepts offer -> acceptance rate = 0.5
  await service.recordOfferOutcome({
    restaurantId: REST_ID,
    primaryDinerId: DINER_1,
    billId: BILL_2,
    outcome: "accepted",
  });
  assert.equal(cards.size, 0);

  // 2. Customer enrolls on a later visit via email OTP; card is NOT created before OTP verify
  await service.requestOtp({
    restaurantSlug: "bistro-demo",
    phone: "9876543210",
    email: "diner@example.com",
    purpose: "enroll",
  });
  assert.equal(sentCodes.length, 1);
  assert.equal(cards.size, 0);

  // Wrong OTP rejected
  await assert.rejects(
    () =>
      service.verifyOtp({
        restaurantSlug: "bistro-demo",
        phone: "9876543210",
        code: "000000",
        purpose: "enroll",
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.code === "INVALID_OTP"
  );

  // Correct OTP creates card
  const verified = await service.verifyOtp({
    restaurantSlug: "bistro-demo",
    phone: "9876543210",
    code: sentCodes[0]!,
    purpose: "enroll",
  });
  assert.equal(cards.size, 1);
  assert.equal(verified.card.verifiedEmail, "diner@example.com");
  assert.match(verified.card.configNotice, /post-pitch/i);

  // 3. Daily stamp cap: 1st paid bill issues stamp, 2nd paid bill same day does NOT
  const s1 = await service.issueStampForPaidBill(REST_ID, BILL_1);
  assert.equal(s1.issued, true);
  const s2 = await service.issueStampForPaidBill(REST_ID, BILL_2);
  assert.equal(s2.issued, false);

  const afterStamps = await service.getCard(REST_ID, verified.card.id);
  assert.equal(afterStamps.stampCount, 6);

  // 4. Idempotent 5-stamp redemption
  const r1 = await service.redeemReward({
    restaurantId: REST_ID,
    loyaltyCardId: verified.card.id,
    billId: BILL_1,
    rewardTier: "5_stamp",
    idempotencyKey: "redeem-key-1",
  });
  assert.equal(r1.stampCount, 1);

  const r2 = await service.redeemReward({
    restaurantId: REST_ID,
    loyaltyCardId: verified.card.id,
    billId: BILL_1,
    rewardTier: "5_stamp",
    idempotencyKey: "redeem-key-1",
  });
  assert.equal(r2.stampCount, 1);
  assert.equal(r2.redemptions.length, 1);

  // 4b. One rating per bill: idempotent repeat succeeds, conflicting score throws 409
  const rate1 = await service.submitRating({
    restaurantId: REST_ID,
    tableSessionId: SESSION_1,
    billId: BILL_1,
    score: 5,
    privateFeedback: "Great service!",
  });
  assert.equal(rate1.ok, true);
  assert.equal(rate1.score, 5);

  const rateRepeat = await service.submitRating({
    restaurantId: REST_ID,
    tableSessionId: SESSION_1,
    billId: BILL_1,
    score: 5,
  });
  assert.equal(rateRepeat.ok, true);

  await assert.rejects(
    () =>
      service.submitRating({
        restaurantId: REST_ID,
        tableSessionId: SESSION_1,
        billId: BILL_1,
        score: 3,
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.code === "BILL_ALREADY_RATED"
  );

  // 5. Observational-only pilot report
  const pilot = await service.getPilotReport(REST_ID);
  assert.equal(pilot.offersDeclined, 1);
  assert.equal(pilot.offersAccepted, 1);
  assert.equal(pilot.offerAcceptanceRate, 0.5);
  assert.equal(pilot.ratingsCount, 1);
  assert.equal(pilot.averageRating, 5);
  assert.equal(pilot.enrolledDinersCount, 1);
  assert.equal(pilot.stampsIssuedCount, 1);
  assert.equal(pilot.redemptionsCount, 1);
  assert.match(pilot.observationNotice, /Observational measures only/i);
});

test("Loyalty OTP requests enforce 60s cooldown and per-IP rate limits", async () => {
  const { pool } = createLoyaltyMemoryPool();
  const service = new LoyaltyService(
    pool as never,
    { sendStaffOtpEmail: async () => {} },
    "otp-secret",
    "phone-secret"
  );

  // 1. Cooldown: immediate second request for the same diner fails with OTP_COOLDOWN
  await service.requestOtp({
    restaurantSlug: "bistro-demo",
    phone: "9876543210",
    email: "diner@example.com",
    purpose: "enroll",
    ip: "10.0.0.1",
    userAgent: "ua-1",
  });
  await assert.rejects(
    () =>
      service.requestOtp({
        restaurantSlug: "bistro-demo",
        phone: "9876543210",
        email: "diner@example.com",
        purpose: "enroll",
        ip: "10.0.0.1",
        userAgent: "ua-1",
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.code === "OTP_COOLDOWN"
  );

  // 2. Per-IP limit: 20 requests across distinct phones from same IP -> 21st fails with OTP_DEVICE_LIMIT
  for (let i = 0; i < 19; i++) {
    await service.requestOtp({
      restaurantSlug: "bistro-demo",
      phone: `98765000${String(i).padStart(2, "0")}`,
      email: `diner${i}@example.com`,
      purpose: "enroll",
      ip: "10.0.0.1",
      userAgent: `ua-distinct-${i}`,
    });
  }
  await assert.rejects(
    () =>
      service.requestOtp({
        restaurantSlug: "bistro-demo",
        phone: "9876500099",
        email: "diner99@example.com",
        purpose: "enroll",
        ip: "10.0.0.1",
        userAgent: "ua-distinct-99",
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.code === "OTP_DEVICE_LIMIT"
  );
});

test("hasActiveMarketingConsent returns true only for active, non-withdrawn consent", async () => {
  const rows: Array<{ opted_in: boolean; withdrawn_at: Date | null }> = [];
  const queryable = {
    query: async () => ({ rows: rows.length > 0 ? [rows[rows.length - 1]!] : [] }),
  } as never;

  assert.equal(await hasActiveMarketingConsent(queryable, REST_ID, DINER_1), false);

  rows.push({ opted_in: false, withdrawn_at: new Date() });
  assert.equal(await hasActiveMarketingConsent(queryable, REST_ID, DINER_1), false);

  rows.push({ opted_in: true, withdrawn_at: null });
  assert.equal(await hasActiveMarketingConsent(queryable, REST_ID, DINER_1), true);

  rows.push({ opted_in: true, withdrawn_at: new Date() });
  assert.equal(await hasActiveMarketingConsent(queryable, REST_ID, DINER_1), false);
});

test("requestOtp purpose=access returns identical generic body without awaiting mocked email sender", async () => {
  const { pool, challenges } = createLoyaltyMemoryPool();
  const sentCodes: string[] = [];
  const seedService = new LoyaltyService(
    pool as never,
    {
      sendStaffOtpEmail: async (p) => {
        sentCodes.push(p.code);
      },
    },
    "otp-secret",
    "phone-secret"
  );

  // Enroll a card for 9876543299 / holder@example.com
  await seedService.requestOtp({
    restaurantSlug: "bistro-demo",
    phone: "9876543299",
    email: "holder@example.com",
    purpose: "enroll",
    ip: "10.0.0.12",
    userAgent: "ua-seed",
  });
  await seedService.verifyOtp({
    restaurantSlug: "bistro-demo",
    phone: "9876543299",
    code: sentCodes[0]!,
    purpose: "enroll",
  });
  for (const ch of challenges) {
    ch.created_at = new Date(Date.now() - 2 * 60_000);
  }

  // Unknown phone response
  const unknownRes = await seedService.requestOtp({
    restaurantSlug: "bistro-demo",
    phone: "9899999999",
    email: "missing@example.com",
    purpose: "access",
    ip: "10.0.0.11",
    userAgent: "ua-access-1",
  });

  // Matching card with deferred (never-yet-resolved) email sender
  let resolveAccessEmail!: () => void;
  const deferredAccessEmail = new Promise<void>((resolve) => {
    resolveAccessEmail = resolve;
  });
  let emailStarted = false;
  let emailFinished = false;

  const nonBlockingService = new LoyaltyService(
    pool as never,
    {
      sendStaffOtpEmail: async () => {
        emailStarted = true;
        await deferredAccessEmail;
        emailFinished = true;
      },
    },
    "otp-secret",
    "phone-secret"
  );

  const matchRes = await nonBlockingService.requestOtp({
    restaurantSlug: "bistro-demo",
    phone: "9876543299",
    email: "holder@example.com",
    purpose: "access",
    ip: "10.0.0.13",
    userAgent: "ua-access-2",
  });

  assert.deepEqual(matchRes, unknownRes);
  assert.equal(emailStarted, true, "email sender should have been started");
  assert.equal(emailFinished, false, "requestOtp must return before email send resolves");

  resolveAccessEmail();
  await deferredAccessEmail;
  assert.equal(emailFinished, true);
});

test("SEC-03: guest submitRating enforces table_session_id ownership (returns 404 for non-owners)", async () => {
  const REST_OTHER = "99999999-9999-4999-8999-999999999999";
  const { pool } = createLoyaltyMemoryPool();
  const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

  const mockPool = {
    ...pool,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_guest_session_by_token_hash")) {
        const tok = String(params?.[0] ?? "");
        if (tok === hash("owner-tok")) {
          return {
            rows: [
              {
                restaurant_id: REST_ID,
                table_session_id: SESSION_1,
                table_id: "33331111-3333-4333-8333-333333333331",
                table_number: "T1",
                session_status: "active",
                primary_diner_id: DINER_1,
                controller_revoked_at: null,
              },
            ],
          };
        }
        if (tok === hash("other-table-tok")) {
          return {
            rows: [
              {
                restaurant_id: REST_ID,
                table_session_id: SESSION_2,
                table_id: "33332222-3333-4333-8333-333333333332",
                table_number: "T2",
                session_status: "active",
                primary_diner_id: DINER_1,
                controller_revoked_at: null,
              },
            ],
          };
        }
        if (tok === hash("other-rest-tok")) {
          return {
            rows: [
              {
                restaurant_id: REST_OTHER,
                table_session_id: "88888888-8888-4888-8888-888888888888",
                table_id: "77777777-7777-4777-8777-777777777777",
                table_number: "T1",
                session_status: "active",
                primary_diner_id: "dddd9999-dddd-4ddd-8ddd-dddddddddddd",
                controller_revoked_at: null,
              },
            ],
          };
        }
        return { rows: [] };
      }
      return pool.query(sql);
    },
  };

  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // (a) Owner guest session succeeds
    const ownerRes = await fetch(`${baseUrl}/api/loyalty/ratings`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=owner-tok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ billId: BILL_1, score: 5, privateFeedback: "Great!" }),
    });
    assert.equal(ownerRes.status, 200);

    // (b) Guest from another table in the same restaurant gets 404
    const otherTableRes = await fetch(`${baseUrl}/api/loyalty/ratings`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=other-table-tok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ billId: BILL_1, score: 1 }),
    });
    assert.equal(otherTableRes.status, 404);

    // (c) Guest from another restaurant gets 404
    const otherRestRes = await fetch(`${baseUrl}/api/loyalty/ratings`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=other-rest-tok`,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ billId: BILL_1, score: 1 }),
    });
    assert.equal(otherRestRes.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Ownership sweep: recordOfferOutcome enforces primary_diner_id ownership (returns 404 for non-owners)", async () => {
  const REST_OTHER = "99999999-9999-4999-8999-999999999999";
  const DINER_OTHER = "dddd2222-dddd-4ddd-8ddd-dddddddddddd";
  const { pool } = createLoyaltyMemoryPool();
  const service = new LoyaltyService(
    pool as never,
    { sendStaffOtpEmail: async () => {} },
    "test-otp-secret",
    "test-phone-secret"
  );

  // (a) Owner diner succeeds
  const ok = await service.recordOfferOutcome({
    restaurantId: REST_ID,
    primaryDinerId: DINER_1,
    billId: BILL_1,
    outcome: "accepted",
  });
  assert.equal(ok.outcome, "accepted");

  // (b) Another diner in the same restaurant gets 404
  await assert.rejects(
    () =>
      service.recordOfferOutcome({
        restaurantId: REST_ID,
        primaryDinerId: DINER_OTHER,
        billId: BILL_1,
        outcome: "declined",
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
  );

  // (c) Diner in another restaurant gets 404
  await assert.rejects(
    () =>
      service.recordOfferOutcome({
        restaurantId: REST_OTHER,
        primaryDinerId: DINER_1,
        billId: BILL_1,
        outcome: "declined",
      }),
    (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
  );
});

test("SEC-09: loyalty session cookie sets HttpOnly, SameSite=Lax, and Secure when frontendOrigin is https", async () => {
  const express = (await import("express")).default;
  const { createLoyaltyRouter, LOYALTY_SESSION_COOKIE_NAME } = await import(
    "./loyalty.routes.js"
  );
  const { API_PATHS } = await import("@restaurant/shared");

  async function verifyCookieForOrigin(frontendOrigin: string): Promise<string> {
    const config = loadApiConfig({
      NODE_ENV: "test",
      PROTOTYPE_DATA_MODE: "dummy",
      PAYMENT_MODE: "test_only",
      FRONTEND_ORIGIN: frontendOrigin,
    });
    const fakeService = {
      verifyOtp: async () => ({
        sessionToken: "tok-loyalty-cookie-test",
        card: { id: "card-1" },
      }),
    };
    const app = express();
    app.use(express.json());
    app.use(createLoyaltyRouter(config, {} as never, fakeService as never));
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_VERIFY}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurantSlug: "demo",
          phone: "9876543210",
          code: "123456",
          purpose: "access",
        }),
      });
      assert.equal(res.status, 200);
      const setCookie = res.headers.get("set-cookie") ?? "";
      assert.ok(setCookie.startsWith(`${LOYALTY_SESSION_COOKIE_NAME}=`));
      return setCookie;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  const httpsCookie = await verifyCookieForOrigin("https://parosa.example.com");
  assert.match(httpsCookie, /;\s*HttpOnly/i);
  assert.match(httpsCookie, /;\s*SameSite=Lax/i);
  assert.match(httpsCookie, /;\s*Secure/i);

  const httpCookie = await verifyCookieForOrigin("http://localhost:3000");
  assert.match(httpCookie, /;\s*HttpOnly/i);
  assert.match(httpCookie, /;\s*SameSite=Lax/i);
  assert.doesNotMatch(httpCookie, /;\s*Secure/i);
});
