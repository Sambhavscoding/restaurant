import type { Pool } from "pg";
import type {
  CreateStaffMemberRequest,
  StaffMemberDto,
  StaffRole,
  StaffSessionDto,
} from "@restaurant/shared";
import { withTenantTransaction } from "../db/tenant-context.js";
import { logSecurityEvent } from "../security/security-log.js";
import type { EmailSender } from "./email-sender.js";
import {
  generateSessionToken,
  generateSixDigitOtp,
  hashIdentifier,
  hashToken,
  hmacOtp,
  OTP_POLICY,
  verifyOtpHmac,
} from "./otp-crypto.js";

export { OTP_POLICY };

export class AuthServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AuthServiceError";
  }
}

export type SessionRevocationHook = (
  restaurantId: string,
  staffId: string
) => void | Promise<void>;

interface StaffLookupRow {
  restaurant_id: string;
  staff_id: string;
  email: string;
  display_name: string;
  role: StaffRole;
  is_active: boolean;
}

const GENERIC_OTP_RESPONSE = {
  ok: true as const,
  message: "If an active staff account exists, a one-time code has been sent.",
};

export class StaffAuthService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly emailSender: EmailSender,
    private readonly otpHmacSecret: string,
    private readonly onSessionsRevoked?: SessionRevocationHook
  ) {}

  async requestOtp(params: {
    email: string;
    restaurantSlug?: string;
    ip: string;
    userAgent: string;
  }): Promise<{ ok: true; message: string }> {
    const email = params.email.trim().toLowerCase();
    if (!email || !email.includes("@")) {
      throw new AuthServiceError(400, "INVALID_EMAIL", "Valid email is required.");
    }

    const lookup = await this.pool.query<StaffLookupRow>(
      "SELECT * FROM app.lookup_active_staff_for_login($1, $2)",
      [email, params.restaurantSlug ?? null]
    );

    if (lookup.rows.length > 1) {
      throw new AuthServiceError(
        400,
        "RESTAURANT_SLUG_REQUIRED",
        "Multiple restaurants match this email; please specify restaurantSlug."
      );
    }

    const staff = lookup.rows[0];
    if (!staff || !staff.is_active) {
      logSecurityEvent({
        event: "otp_request_unknown_or_limited",
        ip: params.ip,
        actorType: "anonymous",
        route: "POST /api/auth/staff/request-otp",
        outcome: "unknown_or_inactive",
      });
      return { ...GENERIC_OTP_RESPONSE };
    }

    const ipHash = hashIdentifier(params.ip || "unknown", this.otpHmacSecret);
    const deviceHash = hashIdentifier(params.userAgent || "unknown", this.otpHmacSecret);
    const code = generateSixDigitOtp();
    const codeHmac = hmacOtp(code, staff.staff_id, this.otpHmacSecret);

    const shouldSend = await withTenantTransaction<boolean>(
      this.pool,
      staff.restaurant_id,
      async (client) => {
        const rateRes = await client.query<{
          recent_15m: string;
          recent_24h: string;
          ip_15m: string;
          device_15m: string;
          seconds_since_last: string | null;
        }>(
          `SELECT
             COUNT(*) FILTER (WHERE staff_id = $1 AND created_at > now() - interval '15 minutes') AS recent_15m,
             COUNT(*) FILTER (WHERE staff_id = $1 AND created_at > now() - interval '24 hours') AS recent_24h,
             COUNT(*) FILTER (WHERE ip_hash = $2 AND created_at > now() - interval '15 minutes') AS ip_15m,
             COUNT(*) FILTER (WHERE device_hash = $3 AND created_at > now() - interval '15 minutes') AS device_15m,
             EXTRACT(EPOCH FROM (now() - MAX(created_at) FILTER (WHERE staff_id = $1))) AS seconds_since_last
           FROM otp_challenges
           WHERE purpose = 'staff_login'
             AND created_at > now() - interval '24 hours'`,
          [staff.staff_id, ipHash, deviceHash]
        );

        const stats = rateRes.rows[0];
        if (stats?.seconds_since_last !== null && Number(stats.seconds_since_last) < OTP_POLICY.RESEND_COOLDOWN_SECONDS) {
          logSecurityEvent({
            event: "otp_request_unknown_or_limited",
            ip: params.ip,
            actorType: "staff",
            actorId: staff.staff_id,
            restaurantId: staff.restaurant_id,
            route: "POST /api/auth/staff/request-otp",
            outcome: "cooldown",
          });
          return false;
        }
        if (Number(stats?.recent_15m ?? 0) >= OTP_POLICY.MAX_SENDS_15M) {
          logSecurityEvent({
            event: "otp_request_unknown_or_limited",
            ip: params.ip,
            actorType: "staff",
            actorId: staff.staff_id,
            restaurantId: staff.restaurant_id,
            route: "POST /api/auth/staff/request-otp",
            outcome: "rate_limit_15m",
          });
          return false;
        }
        if (Number(stats?.recent_24h ?? 0) >= OTP_POLICY.MAX_SENDS_24H) {
          logSecurityEvent({
            event: "otp_request_unknown_or_limited",
            ip: params.ip,
            actorType: "staff",
            actorId: staff.staff_id,
            restaurantId: staff.restaurant_id,
            route: "POST /api/auth/staff/request-otp",
            outcome: "rate_limit_24h",
          });
          return false;
        }
        if (
          Number(stats?.ip_15m ?? 0) >= OTP_POLICY.MAX_SENDS_IP_15M ||
          Number(stats?.device_15m ?? 0) >= OTP_POLICY.MAX_SENDS_DEVICE_15M
        ) {
          logSecurityEvent({
            event: "otp_request_unknown_or_limited",
            ip: params.ip,
            actorType: "staff",
            actorId: staff.staff_id,
            restaurantId: staff.restaurant_id,
            route: "POST /api/auth/staff/request-otp",
            outcome: "device_or_ip_limit",
          });
          return false;
        }

        // New OTP invalidates any previous active challenges
        await client.query(
          `UPDATE otp_challenges
           SET invalidated_at = now()
           WHERE purpose = 'staff_login'
             AND staff_id = $1
             AND consumed_at IS NULL
             AND invalidated_at IS NULL`,
          [staff.staff_id]
        );

        await client.query(
          `INSERT INTO otp_challenges
             (restaurant_id, purpose, staff_id, email_normalized, code_hmac, expires_at, ip_hash, device_hash)
           VALUES ($1, 'staff_login', $2, $3, $4, now() + ($5 || ' minutes')::interval, $6, $7)`,
          [
            staff.restaurant_id,
            staff.staff_id,
            email,
            codeHmac,
            String(OTP_POLICY.EXPIRY_MINUTES),
            ipHash,
            deviceHash,
          ]
        );

        return true;
      }
    );

    if (shouldSend) {
      void this.emailSender
        .sendStaffOtpEmail({
          to: staff.email,
          displayName: staff.display_name,
          code,
          expiresMinutes: OTP_POLICY.EXPIRY_MINUTES,
        })
        .catch((err) => {
          console.error(
            "[staff-auth] Failed to send OTP email:",
            err instanceof Error ? err.message : "unknown_error"
          );
          logSecurityEvent({
            event: "otp_request_unknown_or_limited",
            ip: params.ip,
            actorType: "staff",
            actorId: staff.staff_id,
            restaurantId: staff.restaurant_id,
            route: "POST /api/auth/staff/request-otp",
            outcome: "email_send_failed",
          });
        });
    }

    return { ...GENERIC_OTP_RESPONSE };
  }

  async verifyOtp(params: {
    email: string;
    code: string;
    restaurantSlug?: string;
    ip?: string;
    requestId?: string;
  }): Promise<{ sessionToken: string; session: StaffSessionDto }> {
    const email = params.email.trim().toLowerCase();
    const code = params.code.trim();
    if (!email || !/^\d{6}$/.test(code)) {
      logSecurityEvent({
        event: "otp_verify_failed",
        requestId: params.requestId,
        ip: params.ip,
        actorType: "anonymous",
        route: "POST /api/auth/staff/verify-otp",
        outcome: "invalid_format",
      });
      throw new AuthServiceError(400, "INVALID_OTP_FORMAT", "Email and 6-digit code are required.");
    }

    const lookup = await this.pool.query<StaffLookupRow>(
      "SELECT * FROM app.lookup_active_staff_for_login($1, $2)",
      [email, params.restaurantSlug ?? null]
    );

    if (lookup.rows.length > 1) {
      throw new AuthServiceError(
        400,
        "RESTAURANT_SLUG_REQUIRED",
        "Multiple restaurants match this email; please specify restaurantSlug."
      );
    }

    const staff = lookup.rows[0];
    if (!staff || !staff.is_active) {
      logSecurityEvent({
        event: "otp_verify_failed",
        requestId: params.requestId,
        ip: params.ip,
        actorType: "anonymous",
        route: "POST /api/auth/staff/verify-otp",
        outcome: "unknown_or_inactive",
      });
      throw new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid or expired code.");
    }

    const sessionToken = generateSessionToken();
    const tokenHash = hashToken(sessionToken);

    const outcome = await withTenantTransaction<
      { expiresAt: string } | { error: AuthServiceError }
    >(
      this.pool,
      staff.restaurant_id,
      async (client) => {
        const chRes = await client.query<{
          id: string;
          code_hmac: string;
          wrong_attempts: number;
          expired: boolean;
        }>(
          `SELECT id, code_hmac, wrong_attempts, (expires_at <= now()) AS expired
           FROM otp_challenges
           WHERE purpose = 'staff_login'
             AND staff_id = $1
             AND consumed_at IS NULL
             AND invalidated_at IS NULL
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE`,
          [staff.staff_id]
        );

        const challenge = chRes.rows[0];
        if (!challenge || challenge.expired) {
          throw new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid or expired code.");
        }

        const isValid = verifyOtpHmac(
          code,
          staff.staff_id,
          challenge.code_hmac,
          this.otpHmacSecret
        );

        if (!isValid) {
          const nextAttempts = challenge.wrong_attempts + 1;
          const invalidate = nextAttempts >= OTP_POLICY.MAX_WRONG_ATTEMPTS;
          await client.query(
            `UPDATE otp_challenges
             SET wrong_attempts = $2,
                 invalidated_at = CASE WHEN $3 THEN now() ELSE invalidated_at END
             WHERE id = $1 AND purpose = 'staff_login'`,
            [challenge.id, nextAttempts, invalidate]
          );
          logSecurityEvent({
            event: invalidate ? "otp_locked" : "otp_verify_failed",
            requestId: params.requestId,
            ip: params.ip,
            actorType: "staff",
            actorId: staff.staff_id,
            restaurantId: staff.restaurant_id,
            route: "POST /api/auth/staff/verify-otp",
            outcome: invalidate ? "max_attempts_reached" : "wrong_code",
          });
          return {
            error: new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid or expired code."),
          };
        }

        await client.query(
          "UPDATE otp_challenges SET consumed_at = now() WHERE id = $1 AND purpose = 'staff_login'",
          [challenge.id]
        );

        const sessRes = await client.query<{ expires_at: Date }>(
          `INSERT INTO staff_sessions (restaurant_id, staff_id, token_hash, expires_at)
           VALUES ($1, $2, $3, now() + ($4 || ' hours')::interval)
           RETURNING expires_at`,
          [staff.restaurant_id, staff.staff_id, tokenHash, String(OTP_POLICY.SESSION_EXPIRY_HOURS)]
        );

        return { expiresAt: sessRes.rows[0].expires_at.toISOString() };
      }
    );

    if ("error" in outcome) {
      throw outcome.error;
    }

    const expiresAt = outcome.expiresAt;

    return {
      sessionToken,
      session: {
        staffId: staff.staff_id,
        restaurantId: staff.restaurant_id,
        email: staff.email,
        displayName: staff.display_name,
        role: staff.role,
        expiresAt,
      },
    };
  }

  async logoutSession(sessionToken: string): Promise<void> {
    if (!sessionToken) return;
    const tokenHash = hashToken(sessionToken);
    const lookup = await this.pool.query<{ restaurant_id: string; session_id: string }>(
      "SELECT restaurant_id, session_id FROM app.lookup_staff_session_by_token_hash($1)",
      [tokenHash]
    );
    const row = lookup.rows[0];
    if (!row) return;

    await withTenantTransaction(this.pool, row.restaurant_id, async (client) => {
      await client.query(
        "UPDATE staff_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL",
        [row.session_id]
      );
    });
  }

  async listStaff(restaurantId: string): Promise<StaffMemberDto[]> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<{
        id: string;
        restaurant_id: string;
        email: string;
        display_name: string;
        role: StaffRole;
        is_active: boolean;
        created_at: Date;
      }>(
        `SELECT id, restaurant_id, email, display_name, role, is_active, created_at
         FROM staff_memberships
         ORDER BY created_at ASC`
      );
      return res.rows.map((r) => ({
        id: r.id,
        restaurantId: r.restaurant_id,
        email: r.email,
        displayName: r.display_name,
        role: r.role,
        isActive: r.is_active,
        createdAt: r.created_at.toISOString(),
      }));
    });
  }

  async createStaff(
    restaurantId: string,
    actorStaffId: string,
    input: CreateStaffMemberRequest
  ): Promise<StaffMemberDto> {
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim();
    if (!email || !email.includes("@") || !displayName) {
      throw new AuthServiceError(400, "INVALID_INPUT", "Valid email and displayName are required.");
    }
    if (!["admin", "waiter", "kitchen"].includes(input.role)) {
      throw new AuthServiceError(400, "INVALID_ROLE", "Role must be admin, waiter, or kitchen.");
    }

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM staff_memberships WHERE lower(email) = $1",
        [email]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        throw new AuthServiceError(409, "STAFF_EXISTS", "A staff member with this email already exists.");
      }

      const res = await client.query<{
        id: string;
        restaurant_id: string;
        email: string;
        display_name: string;
        role: StaffRole;
        is_active: boolean;
        created_at: Date;
      }>(
        `INSERT INTO staff_memberships (restaurant_id, email, display_name, role)
         VALUES ($1, $2, $3, $4)
         RETURNING id, restaurant_id, email, display_name, role, is_active, created_at`,
        [restaurantId, email, displayName, input.role]
      );

      const created = res.rows[0];
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'staff.created', 'staff_membership', $3)`,
        [restaurantId, actorStaffId, created.id]
      );

      return {
        id: created.id,
        restaurantId: created.restaurant_id,
        email: created.email,
        displayName: created.display_name,
        role: created.role,
        isActive: created.is_active,
        createdAt: created.created_at.toISOString(),
      };
    });
  }

  async deactivateStaff(
    restaurantId: string,
    actorStaffId: string,
    targetStaffId: string
  ): Promise<void> {
    if (actorStaffId === targetStaffId) {
      throw new AuthServiceError(400, "CANNOT_SELF_DEACTIVATE", "Admins cannot deactivate their own account.");
    }

    await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const updated = await client.query(
        `UPDATE staff_memberships
         SET is_active = false, deactivated_at = now(), updated_at = now()
         WHERE id = $1 AND is_active = true`,
        [targetStaffId]
      );
      if (!updated.rowCount) {
        throw new AuthServiceError(404, "STAFF_NOT_FOUND", "Active staff member not found.");
      }

      await client.query(
        `UPDATE staff_sessions
         SET revoked_at = now()
         WHERE staff_id = $1 AND revoked_at IS NULL`,
        [targetStaffId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'staff.deactivated', 'staff_membership', $3)`,
        [restaurantId, actorStaffId, targetStaffId]
      );
    });

    if (this.onSessionsRevoked) {
      await this.onSessionsRevoked(restaurantId, targetStaffId);
    }
  }
}
