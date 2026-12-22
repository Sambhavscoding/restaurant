import type { Pool } from "pg";
import type {
  LoyaltyCardDto,
  MarketingConsentStatusDto,
  PilotReportDto,
  RewardRedemptionDto,
  RewardTier,
  StampLedgerEntryDto,
  StampLedgerEntryType,
} from "@restaurant/shared";
import type { EmailSender } from "../../auth/email-sender.js";
import {
  generateSessionToken,
  generateSixDigitOtp,
  hashIdentifier,
  hashToken,
  hmacOtp,
  OTP_POLICY,
  verifyOtpHmac,
} from "../../auth/otp-crypto.js";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import {
  GuestCryptoError,
  hashPhoneForRestaurant,
  normalizePhoneNumber,
} from "../guest-sessions/guest-crypto.js";

const LOYALTY_CONFIG_NOTICE =
  "Reward details, minimum bill, and expiry to be configured post-pitch.";
export const MARKETING_NOTICE_VERSION = "v1:loyalty_offers_and_updates";

export async function hasActiveMarketingConsent(
  queryable: Pick<QueryableClient, "query">,
  restaurantId: string,
  primaryDinerId: string
): Promise<boolean> {
  const res = await queryable.query<{ opted_in: boolean; withdrawn_at: Date | null }>(
    `SELECT opted_in, withdrawn_at
     FROM marketing_consents
     WHERE restaurant_id = $1 AND primary_diner_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [restaurantId, primaryDinerId]
  );
  const row = res.rows[0];
  return Boolean(row && row.opted_in === true && row.withdrawn_at === null);
}
const LOYALTY_SESSION_HOURS = 2;

type LoyaltyOtpPurpose = "loyalty_enroll" | "loyalty_access";

function toChallengePurpose(purpose: "enroll" | "access"): LoyaltyOtpPurpose {
  return purpose === "enroll" ? "loyalty_enroll" : "loyalty_access";
}

export class LoyaltyServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "LoyaltyServiceError";
  }
}

interface LoyaltyCardRow {
  id: string;
  restaurant_id: string;
  primary_diner_id: string;
  verified_email: string;
  stamp_count: number;
  created_at: Date;
}

interface LedgerRow {
  id: string;
  bill_id: string | null;
  earned_date: Date | string;
  delta: number;
  entry_type?: StampLedgerEntryType;
  created_at: Date;
}

interface RedemptionRow {
  id: string;
  bill_id: string;
  reward_tier: RewardTier;
  redeemed_at: Date;
}

export class LoyaltyService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly emailSender: EmailSender,
    private readonly otpHmacSecret: string,
    private readonly phoneHmacSecret: string
  ) {}

  private async resolveRestaurantId(slug: string): Promise<{ id: string; name: string }> {
    const clean = slug.trim();
    if (!clean) {
      throw new LoyaltyServiceError("RESTAURANT_SLUG_REQUIRED", "Restaurant slug is required.", 400);
    }
    const res = await this.pool.query<{ restaurant_id: string; restaurant_name: string }>(
      "SELECT * FROM app.lookup_restaurant_by_slug($1)",
      [clean]
    );
    const row = res.rows[0];
    if (!row) {
      throw new LoyaltyServiceError("RESTAURANT_NOT_FOUND", "Restaurant not found.", 404);
    }
    return { id: row.restaurant_id, name: row.restaurant_name };
  }

  private normalizeAndHashPhone(rawPhone: string, restaurantId: string): {
    phoneHash: string;
    last4: string;
  } {
    try {
      const { e164, last4 } = normalizePhoneNumber(rawPhone);
      const phoneHash = hashPhoneForRestaurant(e164, restaurantId, this.phoneHmacSecret);
      return { phoneHash, last4 };
    } catch (err) {
      if (err instanceof GuestCryptoError) {
        throw new LoyaltyServiceError(err.code, err.message, err.statusCode);
      }
      throw err;
    }
  }

  private async isBillOwnedByDiner(
    client: QueryableClient,
    restaurantId: string,
    billId: string,
    primaryDinerId: string
  ): Promise<boolean> {
    const cleanBillId = billId.trim();
    if (!cleanBillId) return false;
    const res = await client.query<{ id: string }>(
      `SELECT b.id
       FROM bills b
       JOIN table_sessions ts
         ON ts.restaurant_id = b.restaurant_id
        AND ts.id = b.table_session_id
       WHERE b.restaurant_id = $1
         AND b.id = $2
         AND ts.primary_diner_id = $3
       LIMIT 1`,
      [restaurantId, cleanBillId, primaryDinerId]
    );
    return Boolean(res.rows[0]);
  }

  private async loadCardDetails(
    client: QueryableClient,
    card: LoyaltyCardRow
  ): Promise<LoyaltyCardDto> {
    const [ledgerRes, redRes, restRes, consentRes] = await Promise.all([
      client.query<LedgerRow>(
        `SELECT id, bill_id, earned_date, delta, entry_type, created_at
         FROM stamp_ledger_entries
         WHERE loyalty_card_id = $1
         ORDER BY created_at DESC`,
        [card.id]
      ),
      client.query<RedemptionRow>(
        `SELECT id, bill_id, reward_tier, redeemed_at
         FROM reward_redemptions
         WHERE loyalty_card_id = $1
         ORDER BY redeemed_at DESC`,
        [card.id]
      ),
      client.query<{ name: string }>(
        `SELECT name FROM restaurants WHERE id = $1 LIMIT 1`,
        [card.restaurant_id]
      ),
      client.query<{
        opted_in: boolean;
        notice_version: string;
        source: string;
        withdrawn_at: Date | null;
        created_at: Date;
      }>(
        `SELECT opted_in, notice_version, source, withdrawn_at, created_at
         FROM marketing_consents
         WHERE restaurant_id = $1 AND primary_diner_id = $2
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [card.restaurant_id, card.primary_diner_id]
      ),
    ]);

    const latestConsent = consentRes.rows[0];
    const marketingConsent: MarketingConsentStatusDto = latestConsent
      ? {
          optedIn: latestConsent.opted_in && latestConsent.withdrawn_at === null,
          noticeVersion: latestConsent.notice_version,
          source: latestConsent.source,
          updatedAt: new Date(latestConsent.created_at).toISOString(),
          withdrawnAt: latestConsent.withdrawn_at
            ? new Date(latestConsent.withdrawn_at).toISOString()
            : null,
        }
      : {
          optedIn: false,
          noticeVersion: null,
          source: null,
          updatedAt: null,
          withdrawnAt: null,
        };

    const ledger: StampLedgerEntryDto[] = ledgerRes.rows.map((r) => ({
      id: r.id,
      billId: r.bill_id,
      earnedDate:
        r.earned_date instanceof Date
          ? r.earned_date.toISOString().slice(0, 10)
          : String(r.earned_date).slice(0, 10),
      delta: r.delta,
      ...(r.entry_type ? { entryType: r.entry_type } : {}),
      createdAt: new Date(r.created_at).toISOString(),
    }));

    const redemptions: RewardRedemptionDto[] = redRes.rows.map((r) => ({
      id: r.id,
      billId: r.bill_id,
      rewardTier: r.reward_tier,
      redeemedAt: new Date(r.redeemed_at).toISOString(),
    }));

    return {
      id: card.id,
      restaurantId: card.restaurant_id,
      ...(restRes.rows[0]?.name ? { restaurantName: restRes.rows[0].name } : {}),
      primaryDinerId: card.primary_diner_id,
      verifiedEmail: card.verified_email,
      stampCount: card.stamp_count,
      configNotice: LOYALTY_CONFIG_NOTICE,
      marketingConsent,
      ledger,
      redemptions,
      createdAt: new Date(card.created_at).toISOString(),
    };
  }

  async recordOfferOutcome(params: {
    restaurantId: string;
    primaryDinerId: string;
    billId: string;
    outcome: "accepted" | "declined";
  }): Promise<{ ok: true; outcome: "accepted" | "declined" }> {
    if (params.outcome !== "accepted" && params.outcome !== "declined") {
      throw new LoyaltyServiceError("INVALID_OUTCOME", "Outcome must be accepted or declined.", 400);
    }

    await withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const upd = await client.query<{ loyalty_offer_outcome: string }>(
        `UPDATE bills
         SET loyalty_offer_outcome = $2,
             updated_at = now()
         WHERE id = $1
           AND EXISTS (
             SELECT 1 FROM table_sessions ts
             WHERE ts.restaurant_id = bills.restaurant_id
               AND ts.id = bills.table_session_id
               AND ts.primary_diner_id = $3
           )
           AND (loyalty_offer_outcome IS NULL OR loyalty_offer_outcome = 'offered')
         RETURNING loyalty_offer_outcome`,
        [params.billId, params.outcome, params.primaryDinerId]
      );

      if (!upd.rows[0]) {
        const cur = await client.query<{ loyalty_offer_outcome: string | null }>(
          `SELECT bills.loyalty_offer_outcome
           FROM bills
           JOIN table_sessions ts
             ON ts.restaurant_id = bills.restaurant_id
            AND ts.id = bills.table_session_id
           WHERE bills.id = $1
             AND ts.primary_diner_id = $2
           LIMIT 1`,
          [params.billId, params.primaryDinerId]
        );
        if (!cur.rows[0]) {
          throw new LoyaltyServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
        }
        if (cur.rows[0].loyalty_offer_outcome !== params.outcome) {
          throw new LoyaltyServiceError(
            "OFFER_ALREADY_DECIDED",
            `Loyalty offer for this bill was already ${cur.rows[0].loyalty_offer_outcome}.`,
            409
          );
        }
      }
    });

    return { ok: true, outcome: params.outcome };
  }

  async requestOtp(params: {
    restaurantSlug: string;
    phone: string;
    email: string;
    purpose: "enroll" | "access";
    billId?: string;
    ip?: string;
    userAgent?: string;
  }): Promise<{ ok: true; message: string }> {
    const cleanEmail = params.email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      throw new LoyaltyServiceError("INVALID_EMAIL", "Valid email address is required.", 400);
    }
    if (params.purpose !== "enroll" && params.purpose !== "access") {
      throw new LoyaltyServiceError("INVALID_PURPOSE", "Purpose must be enroll or access.", 400);
    }

    const challengePurpose = toChallengePurpose(params.purpose);
    const restaurant = await this.resolveRestaurantId(params.restaurantSlug);
    const { phoneHash, last4 } = this.normalizeAndHashPhone(params.phone, restaurant.id);
    const ipHash = hashIdentifier(params.ip || "unknown", this.otpHmacSecret);
    const deviceHash = hashIdentifier(params.userAgent || "unknown", this.otpHmacSecret);
    const code = generateSixDigitOtp();

    let shouldSendEmail = false;
    await withTenantTransaction(this.pool, restaurant.id, async (client) => {
      let primaryDinerId: string;
      if (params.purpose === "enroll") {
        const dinerRes = await client.query<{ id: string }>(
          `INSERT INTO primary_diners (restaurant_id, phone_hash, phone_last4)
           VALUES ($1, $2, $3)
           ON CONFLICT (restaurant_id, phone_hash)
           DO UPDATE SET phone_last4 = EXCLUDED.phone_last4
           RETURNING id`,
          [restaurant.id, phoneHash, last4]
        );
        primaryDinerId = dinerRes.rows[0]!.id;
      } else {
        const dinerRes = await client.query<{ id: string }>(
          `SELECT id FROM primary_diners WHERE phone_hash = $1 LIMIT 1`,
          [phoneHash]
        );
        if (!dinerRes.rows[0]) {
          return;
        }
        primaryDinerId = dinerRes.rows[0].id;
      }

      const cardRes = await client.query<{ id: string; verified_email: string }>(
        `SELECT id, verified_email FROM loyalty_cards WHERE primary_diner_id = $1 LIMIT 1`,
        [primaryDinerId]
      );
      const existingCard = cardRes.rows[0];

      if (params.purpose === "enroll" && existingCard) {
        throw new LoyaltyServiceError(
          "CARD_ALREADY_EXISTS",
          "A loyalty card is already linked to this phone. Use Access Card instead.",
          409
        );
      }

      if (params.purpose === "access") {
        if (!existingCard || existingCard.verified_email.toLowerCase() !== cleanEmail) {
          return;
        }
      }

      const rateRes = await client.query<{
        recent_15m: string;
        recent_24h: string;
        ip_15m: string;
        device_15m: string;
        seconds_since_last: string | null;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE primary_diner_id = $1 AND created_at > now() - interval '15 minutes') AS recent_15m,
           COUNT(*) FILTER (WHERE primary_diner_id = $1 AND created_at > now() - interval '24 hours') AS recent_24h,
           COUNT(*) FILTER (WHERE ip_hash = $2 AND created_at > now() - interval '15 minutes') AS ip_15m,
           COUNT(*) FILTER (WHERE device_hash = $3 AND created_at > now() - interval '15 minutes') AS device_15m,
           EXTRACT(EPOCH FROM (now() - MAX(created_at) FILTER (WHERE primary_diner_id = $1))) AS seconds_since_last
         FROM otp_challenges
         WHERE purpose IN ('loyalty_enroll', 'loyalty_access')
           AND created_at > now() - interval '24 hours'`,
        [primaryDinerId, ipHash, deviceHash]
      );

      const stats = rateRes.rows[0];
      if (
        stats?.seconds_since_last !== null &&
        stats?.seconds_since_last !== undefined &&
        Number(stats.seconds_since_last) < OTP_POLICY.RESEND_COOLDOWN_SECONDS
      ) {
        throw new LoyaltyServiceError(
          "OTP_COOLDOWN",
          "Please wait 60 seconds before requesting another code.",
          429
        );
      }
      if (Number(stats?.recent_15m ?? 0) >= OTP_POLICY.MAX_SENDS_15M) {
        throw new LoyaltyServiceError(
          "OTP_RATE_LIMIT",
          "Too many OTP requests; try again later.",
          429
        );
      }
      if (Number(stats?.recent_24h ?? 0) >= OTP_POLICY.MAX_SENDS_24H) {
        throw new LoyaltyServiceError(
          "OTP_DAILY_LIMIT",
          "Daily OTP limit reached for this phone.",
          429
        );
      }
      if (
        Number(stats?.ip_15m ?? 0) >= OTP_POLICY.MAX_SENDS_IP_15M ||
        Number(stats?.device_15m ?? 0) >= OTP_POLICY.MAX_SENDS_DEVICE_15M
      ) {
        throw new LoyaltyServiceError(
          "OTP_DEVICE_LIMIT",
          "Too many OTP requests from this device or network.",
          429
        );
      }

      await client.query(
        `UPDATE otp_challenges
         SET invalidated_at = now()
         WHERE purpose = $1
           AND primary_diner_id = $2
           AND consumed_at IS NULL
           AND invalidated_at IS NULL`,
        [challengePurpose, primaryDinerId]
      );

      const codeHmac = hmacOtp(code, primaryDinerId, this.otpHmacSecret);
      const expiresAt = new Date(Date.now() + OTP_POLICY.EXPIRY_MINUTES * 60_000);
      const verifiedBillId =
        params.billId &&
        (await this.isBillOwnedByDiner(client, restaurant.id, params.billId, primaryDinerId))
          ? params.billId.trim()
          : null;

      await client.query(
        `INSERT INTO otp_challenges (
           restaurant_id, purpose, primary_diner_id, email_normalized, bill_id,
           code_hmac, expires_at, ip_hash, device_hash
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          restaurant.id,
          challengePurpose,
          primaryDinerId,
          cleanEmail,
          verifiedBillId,
          codeHmac,
          expiresAt,
          ipHash,
          deviceHash,
        ]
      );
      shouldSendEmail = true;
    });

    if (shouldSendEmail) {
      const sendPromise = this.emailSender.sendStaffOtpEmail({
        to: cleanEmail,
        displayName: restaurant.name,
        code,
        expiresMinutes: OTP_POLICY.EXPIRY_MINUTES,
      });
      if (params.purpose === "access") {
        void sendPromise.catch((err) => {
          console.error(
            "[loyalty] access OTP email send failed:",
            err instanceof Error ? err.message : "unknown"
          );
        });
      } else {
        await sendPromise;
      }
    }

    return {
      ok: true,
      message: "If a matching loyalty card exists, a verification code has been sent to your email.",
    };
  }

  private async recordMarketingConsentTx(
    client: QueryableClient,
    params: {
      restaurantId: string;
      primaryDinerId: string;
      optedIn: boolean;
      source: string;
    }
  ): Promise<void> {
    if (params.optedIn) {
      await client.query(
        `INSERT INTO marketing_consents (
           restaurant_id, primary_diner_id, opted_in, notice_version, source, withdrawn_at
         )
         VALUES ($1, $2, true, $3, $4, NULL)`,
        [params.restaurantId, params.primaryDinerId, MARKETING_NOTICE_VERSION, params.source]
      );
      return;
    }

    await client.query(
      `UPDATE marketing_consents
       SET withdrawn_at = now()
       WHERE restaurant_id = $1
         AND primary_diner_id = $2
         AND opted_in = true
         AND withdrawn_at IS NULL`,
      [params.restaurantId, params.primaryDinerId]
    );

    await client.query(
      `INSERT INTO marketing_consents (
         restaurant_id, primary_diner_id, opted_in, notice_version, source, withdrawn_at
       )
       VALUES ($1, $2, false, $3, $4, now())`,
      [params.restaurantId, params.primaryDinerId, MARKETING_NOTICE_VERSION, params.source]
    );
  }

  async updateMarketingConsent(params: {
    restaurantId: string;
    loyaltyCardId: string;
    optedIn: boolean;
    source: string;
  }): Promise<LoyaltyCardDto> {
    return withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const cardRes = await client.query<LoyaltyCardRow>(
        `SELECT * FROM loyalty_cards WHERE id = $1 FOR UPDATE`,
        [params.loyaltyCardId]
      );
      const card = cardRes.rows[0];
      if (!card) {
        throw new LoyaltyServiceError("CARD_NOT_FOUND", "Loyalty card not found.", 404);
      }

      await this.recordMarketingConsentTx(client, {
        restaurantId: params.restaurantId,
        primaryDinerId: card.primary_diner_id,
        optedIn: params.optedIn,
        source: params.source,
      });

      return this.loadCardDetails(client, card);
    });
  }

  async verifyOtp(params: {
    restaurantSlug: string;
    phone: string;
    code: string;
    purpose: "enroll" | "access";
    marketingConsent?: boolean;
  }): Promise<{ sessionToken: string; card: LoyaltyCardDto }> {
    const cleanCode = params.code.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new LoyaltyServiceError("INVALID_OTP", "Enter the 6-digit verification code.", 400);
    }

    const challengePurpose = toChallengePurpose(params.purpose);
    const restaurant = await this.resolveRestaurantId(params.restaurantSlug);
    const { phoneHash } = this.normalizeAndHashPhone(params.phone, restaurant.id);

    const outcome = await withTenantTransaction<
      { sessionToken: string; card: LoyaltyCardDto } | { error: LoyaltyServiceError }
    >(this.pool, restaurant.id, async (client) => {
      const dinerRes = await client.query<{ id: string }>(
        `SELECT id FROM primary_diners WHERE phone_hash = $1 LIMIT 1`,
        [phoneHash]
      );
      const diner = dinerRes.rows[0];
      if (!diner) {
        throw new LoyaltyServiceError("INVALID_OTP", "Invalid or expired verification code.", 401);
      }

      const chRes = await client.query<{
        id: string;
        email_normalized: string;
        code_hmac: string;
        wrong_attempts: number;
        expires_at: Date;
        bill_id: string | null;
      }>(
        `SELECT id, email_normalized, code_hmac, wrong_attempts, expires_at, bill_id
         FROM otp_challenges
         WHERE purpose = $1
           AND primary_diner_id = $2
           AND consumed_at IS NULL
           AND invalidated_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE`,
        [challengePurpose, diner.id]
      );
      const ch = chRes.rows[0];
      if (
        !ch ||
        new Date(ch.expires_at).getTime() <= Date.now() ||
        ch.wrong_attempts >= OTP_POLICY.MAX_WRONG_ATTEMPTS
      ) {
        throw new LoyaltyServiceError("INVALID_OTP", "Verification code expired or locked.", 401);
      }

      if (!verifyOtpHmac(cleanCode, diner.id, ch.code_hmac, this.otpHmacSecret)) {
        const nextAttempts = ch.wrong_attempts + 1;
        const invalidate = nextAttempts >= OTP_POLICY.MAX_WRONG_ATTEMPTS;
        await client.query(
          `UPDATE otp_challenges
           SET wrong_attempts = $3,
               invalidated_at = CASE WHEN $4 THEN now() ELSE invalidated_at END
           WHERE id = $1 AND purpose = $2`,
          [ch.id, challengePurpose, nextAttempts, invalidate]
        );
        return { error: new LoyaltyServiceError("INVALID_OTP", "Invalid verification code.", 401) };
      }

      await client.query(
        `UPDATE otp_challenges SET consumed_at = now() WHERE id = $1 AND purpose = $2`,
        [ch.id, challengePurpose]
      );

      if (params.purpose === "enroll") {
        const verifiedBillId =
          ch.bill_id &&
          (await this.isBillOwnedByDiner(client, restaurant.id, ch.bill_id, diner.id))
            ? ch.bill_id
            : null;

        const insertedCardRes = await client.query<{ id: string }>(
          `INSERT INTO loyalty_cards (restaurant_id, primary_diner_id, verified_email, stamp_count)
           VALUES ($1, $2, $3, 2)
           ON CONFLICT (restaurant_id, primary_diner_id) DO NOTHING
           RETURNING id`,
          [restaurant.id, diner.id, ch.email_normalized]
        );

        if (insertedCardRes.rows[0]) {
          await client.query(
            `INSERT INTO stamp_ledger_entries (
               restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type
             )
             VALUES ($1, $2, $3, $4, CURRENT_DATE, 2, 'enroll')
             ON CONFLICT DO NOTHING`,
            [restaurant.id, insertedCardRes.rows[0].id, diner.id, verifiedBillId]
          );
        }

        if (verifiedBillId) {
          await client.query(
            `UPDATE bills
             SET loyalty_offer_outcome = 'accepted',
                 updated_at = now()
             WHERE id = $1
               AND EXISTS (
                 SELECT 1 FROM table_sessions ts
                 WHERE ts.restaurant_id = bills.restaurant_id
                   AND ts.id = bills.table_session_id
                   AND ts.primary_diner_id = $2
               )
               AND (loyalty_offer_outcome IS NULL OR loyalty_offer_outcome = 'offered')`,
            [verifiedBillId, diner.id]
          );
        }
      }

      const cardRes = await client.query<LoyaltyCardRow>(
        `SELECT * FROM loyalty_cards WHERE primary_diner_id = $1 LIMIT 1`,
        [diner.id]
      );
      const cardRow = cardRes.rows[0];
      if (!cardRow) {
        throw new LoyaltyServiceError("CARD_NOT_FOUND", "Loyalty card not found.", 404);
      }

      const sessionToken = generateSessionToken();
      const tokenHash = hashToken(sessionToken);
      const expiresAt = new Date(Date.now() + LOYALTY_SESSION_HOURS * 3600_000);

      await client.query(
        `INSERT INTO loyalty_access_sessions (
           restaurant_id, primary_diner_id, loyalty_card_id, token_hash, expires_at
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [restaurant.id, diner.id, cardRow.id, tokenHash, expiresAt]
      );

      const card = await this.loadCardDetails(client, cardRow);
      if (params.marketingConsent === true) {
        await this.recordMarketingConsentTx(client, {
          restaurantId: restaurant.id,
          primaryDinerId: diner.id,
          optedIn: true,
          source: params.purpose === "enroll" ? "loyalty_enroll" : "loyalty_access",
        });
        return { sessionToken, card: await this.loadCardDetails(client, cardRow) };
      }
      return { sessionToken, card };
    });

    if ("error" in outcome) {
      throw outcome.error;
    }

    return outcome;
  }

  async lookupSession(token: string): Promise<{
    restaurantId: string;
    primaryDinerId: string;
    loyaltyCardId: string;
  } | null> {
    if (!token) return null;
    const tokenHash = hashToken(token);
    const res = await this.pool.query<{
      restaurant_id: string;
      primary_diner_id: string;
      loyalty_card_id: string;
    }>("SELECT * FROM app.lookup_loyalty_session_by_token_hash($1)", [tokenHash]);
    const row = res.rows[0];
    if (!row) return null;
    return {
      restaurantId: row.restaurant_id,
      primaryDinerId: row.primary_diner_id,
      loyaltyCardId: row.loyalty_card_id,
    };
  }

  async getCard(restaurantId: string, loyaltyCardId: string): Promise<LoyaltyCardDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<LoyaltyCardRow>(
        `SELECT * FROM loyalty_cards WHERE id = $1 LIMIT 1`,
        [loyaltyCardId]
      );
      const row = res.rows[0];
      if (!row) {
        throw new LoyaltyServiceError("CARD_NOT_FOUND", "Loyalty card not found.", 404);
      }
      return this.loadCardDetails(client, row);
    });
  }

  async issueStampForPaidBill(
    restaurantId: string,
    billId: string
  ): Promise<{ issued: boolean; loyaltyCardId?: string }> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const billRes = await client.query<{
        id: string;
        status: string;
        primary_diner_id: string | null;
      }>(
        `SELECT b.id, b.status, ts.primary_diner_id
         FROM bills b
         JOIN table_sessions ts ON ts.restaurant_id = b.restaurant_id AND ts.id = b.table_session_id
         WHERE b.id = $1
         LIMIT 1`,
        [billId]
      );
      const bill = billRes.rows[0];
      if (!bill || bill.status !== "paid" || !bill.primary_diner_id) {
        return { issued: false };
      }

      const cardRes = await client.query<{ id: string }>(
        `SELECT id FROM loyalty_cards WHERE primary_diner_id = $1 FOR UPDATE`,
        [bill.primary_diner_id]
      );
      const card = cardRes.rows[0];
      if (!card) {
        return { issued: false };
      }

      // Max 1 stamp per primary phone per day via partial unique index on entry_type IN ('earn', 'enroll')
      const ledgerRes = await client.query<{ id: string }>(
        `INSERT INTO stamp_ledger_entries (
           restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type
         )
         VALUES ($1, $2, $3, $4, CURRENT_DATE, 1, 'earn')
         ON CONFLICT (restaurant_id, primary_diner_id, earned_date)
           WHERE entry_type IN ('earn', 'enroll')
           DO NOTHING
         RETURNING id`,
        [restaurantId, card.id, bill.primary_diner_id, bill.id]
      );

      if (!ledgerRes.rows[0]) {
        return { issued: false, loyaltyCardId: card.id };
      }

      await client.query(
        `UPDATE loyalty_cards
         SET stamp_count = stamp_count + 1,
             updated_at = now()
         WHERE id = $1`,
        [card.id]
      );

      return { issued: true, loyaltyCardId: card.id };
    });
  }

  async redeemReward(params: {
    restaurantId: string;
    loyaltyCardId: string;
    billId: string;
    rewardTier: RewardTier;
    idempotencyKey: string;
  }): Promise<LoyaltyCardDto> {
    if (params.rewardTier !== "5_stamp" && params.rewardTier !== "10_stamp") {
      throw new LoyaltyServiceError("INVALID_TIER", "Reward tier must be 5_stamp or 10_stamp.", 400);
    }
    const cleanKey = params.idempotencyKey.trim();
    if (!cleanKey || cleanKey.length > 120) {
      throw new LoyaltyServiceError("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 400);
    }

    const cost = params.rewardTier === "10_stamp" ? 10 : 5;

    return withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const cardRes = await client.query<LoyaltyCardRow>(
        `SELECT * FROM loyalty_cards WHERE id = $1 FOR UPDATE`,
        [params.loyaltyCardId]
      );
      const card = cardRes.rows[0];
      if (!card) {
        throw new LoyaltyServiceError("CARD_NOT_FOUND", "Loyalty card not found.", 404);
      }

      const existingRes = await client.query<{ id: string }>(
        `SELECT id FROM reward_redemptions
         WHERE loyalty_card_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [card.id, cleanKey]
      );
      if (existingRes.rows[0]) {
        return this.loadCardDetails(client, card);
      }

      const ownsBill = await this.isBillOwnedByDiner(
        client,
        params.restaurantId,
        params.billId,
        card.primary_diner_id
      );
      if (!ownsBill) {
        throw new LoyaltyServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
      }

      if (card.stamp_count < cost) {
        throw new LoyaltyServiceError(
          "INSUFFICIENT_STAMPS",
          `Need ${cost} stamps to redeem ${params.rewardTier} (current: ${card.stamp_count}).`,
          409
        );
      }

      const updatedRes = await client.query<LoyaltyCardRow>(
        `UPDATE loyalty_cards
         SET stamp_count = stamp_count - $2,
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [card.id, cost]
      );

      await client.query(
        `INSERT INTO stamp_ledger_entries (
           restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type
         )
         VALUES ($1, $2, $3, $4, CURRENT_DATE, $5, 'redeem')`,
        [params.restaurantId, card.id, card.primary_diner_id, params.billId, -cost]
      );

      await client.query(
        `INSERT INTO reward_redemptions (
           restaurant_id, loyalty_card_id, bill_id, reward_tier, idempotency_key
         )
         VALUES ($1, $2, $3, $4, $5)`,
        [params.restaurantId, card.id, params.billId, params.rewardTier, cleanKey]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'guest', $2, 'loyalty.reward_redeemed', 'loyalty_card', $3, $4)`,
        [params.restaurantId, card.primary_diner_id, card.id, params.rewardTier]
      );

      return this.loadCardDetails(client, updatedRes.rows[0]!);
    });
  }

  async submitRating(params: {
    restaurantId: string;
    tableSessionId: string;
    billId: string;
    score: number;
    privateFeedback?: string;
  }): Promise<{ ok: true; score: number }> {
    const score = Math.trunc(params.score);
    if (!Number.isInteger(score) || score < 1 || score > 5) {
      throw new LoyaltyServiceError("INVALID_SCORE", "Rating score must be between 1 and 5.", 400);
    }

    await withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const upd = await client.query<{ rating_score: number }>(
        `UPDATE bills
         SET rating_score = $2,
             private_feedback = $3,
             rated_at = now(),
             updated_at = now()
         WHERE id = $1
           AND table_session_id = $4
           AND rating_score IS NULL
         RETURNING rating_score`,
        [params.billId, score, params.privateFeedback?.trim() || null, params.tableSessionId]
      );

      if (!upd.rows[0]) {
        const cur = await client.query<{ rating_score: number | null }>(
          `SELECT rating_score FROM bills WHERE id = $1 AND table_session_id = $2 LIMIT 1`,
          [params.billId, params.tableSessionId]
        );
        if (!cur.rows[0]) {
          throw new LoyaltyServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
        }
        if (cur.rows[0].rating_score !== score) {
          throw new LoyaltyServiceError(
            "BILL_ALREADY_RATED",
            "This bill has already been rated.",
            409
          );
        }
      }
    });

    return { ok: true, score };
  }

  async getPilotReport(restaurantId: string): Promise<PilotReportDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const [offersRes, enrolledRes, returnsRes, stampsRes, redemptionsRes, ordersRes, ratingsRes] =
        await Promise.all([
          client.query<{ outcome: string; cnt: number }>(
            `SELECT loyalty_offer_outcome AS outcome, COUNT(*)::int AS cnt
             FROM bills
             WHERE loyalty_offer_outcome IS NOT NULL
             GROUP BY loyalty_offer_outcome`
          ),
          client.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM loyalty_cards`),
          client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM (
               SELECT lc.primary_diner_id
               FROM loyalty_cards lc
               JOIN table_sessions ts
                 ON ts.restaurant_id = lc.restaurant_id
                AND ts.primary_diner_id = lc.primary_diner_id
               JOIN bills b
                 ON b.restaurant_id = ts.restaurant_id
                AND b.table_session_id = ts.id
               WHERE b.status = 'paid'
                 AND b.paid_at >= now() - interval '60 days'
               GROUP BY lc.primary_diner_id
               HAVING COUNT(DISTINCT b.id) >= 2
             ) returns_60d`
          ),
          client.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM stamp_ledger_entries`),
          client.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM reward_redemptions`),
          client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM orders WHERE status = 'Served'`
          ),
          client.query<{ cnt: number; avg_score: string | null }>(
            `SELECT COUNT(*)::int AS cnt, AVG(rating_score)::numeric(4,2) AS avg_score
             FROM bills
             WHERE rating_score IS NOT NULL`
          ),
        ]);

      let offersAccepted = 0;
      let offersDeclined = 0;
      let offersTotal = 0;
      for (const r of offersRes.rows) {
        offersTotal += r.cnt;
        if (r.outcome === "accepted") offersAccepted = r.cnt;
        else if (r.outcome === "declined") offersDeclined = r.cnt;
      }

      const offerAcceptanceRate =
        offersTotal > 0 ? Math.round((offersAccepted / offersTotal) * 1000) / 1000 : 0;

      const avgRaw = ratingsRes.rows[0]?.avg_score;

      return {
        offersTotal,
        offersAccepted,
        offersDeclined,
        offerAcceptanceRate,
        enrolledDinersCount: enrolledRes.rows[0]?.cnt ?? 0,
        enrolled60DayReturnCount: returnsRes.rows[0]?.cnt ?? 0,
        stampsIssuedCount: stampsRes.rows[0]?.cnt ?? 0,
        redemptionsCount: redemptionsRes.rows[0]?.cnt ?? 0,
        completedOrdersCount: ordersRes.rows[0]?.cnt ?? 0,
        ratingsCount: ratingsRes.rows[0]?.cnt ?? 0,
        averageRating: avgRaw !== null && avgRaw !== undefined ? Number(avgRaw) : null,
        observationNotice:
          "Observational measures only — no causal comparison between enrolled and non-enrolled diners",
      };
    });
  }
}
