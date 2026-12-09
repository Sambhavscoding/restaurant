import type { Pool } from "pg";
import type { AuditEventDto, PrivacyNoticeDto } from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";

const REDACTED_KEYS = new Set([
  "secret",
  "otp",
  "code",
  "token",
  "sessiontoken",
  "password",
  "apikey",
  "hmac",
  "signature",
  "allergy",
  "allergytext",
  "allergydetails",
  "details",
  "paymentpayload",
  "privatefeedback",
  "rawbody",
  "phone",
]);

export function redactSensitiveForLog<T>(input: T): T {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveForLog(item)) as unknown as T;
  }
  if (typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitiveForLog(v);
      }
    }
    return out as T;
  }
  return input;
}

export class AuditServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "AuditServiceError";
  }
}

interface AuditEventRow {
  id: string;
  restaurant_id: string;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  reason: string | null;
  created_at: Date;
}

export class AuditService {
  constructor(private readonly pool: Pick<Pool, "connect" | "query">) {}

  async listAuditEvents(restaurantId: string, limit = 100): Promise<AuditEventDto[]> {
    const safeLimit = Math.max(1, Math.min(250, Math.trunc(limit)));
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<AuditEventRow>(
        `SELECT id, restaurant_id, actor_type, actor_id, action, target_type, target_id, reason, created_at
         FROM audit_events
         ORDER BY created_at DESC, id DESC
         LIMIT $1`,
        [safeLimit]
      );
      return res.rows.map((r) => ({
        id: r.id,
        restaurantId: r.restaurant_id,
        actorType: r.actor_type,
        actorId: r.actor_id,
        action: r.action,
        targetType: r.target_type,
        targetId: r.target_id,
        reason: r.reason,
        createdAt: new Date(r.created_at).toISOString(),
      }));
    });
  }

  /**
   * Withdraws marketing consent immediately while retaining only the minimal
   * keyed suppression record (phone_hash via primary_diner_id, restaurant, withdrawn_at, source).
   */
  async withdrawMarketingConsent(params: {
    restaurantId: string;
    primaryDinerId: string;
    source: string;
  }): Promise<{ ok: true; withdrawnAt: string }> {
    const cleanSource = params.source.trim() || "guest_request";
    return withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const res = await client.query<{ withdrawn_at: Date }>(
        `INSERT INTO marketing_consents (
           restaurant_id, primary_diner_id, opted_in, notice_version, source, withdrawn_at
         )
         VALUES ($1, $2, false, 'v1', $3, now())
         RETURNING withdrawn_at`,
        [params.restaurantId, params.primaryDinerId, cleanSource]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'guest', $2, 'privacy.marketing_withdrawn', 'primary_diner', $2, $3)`,
        [params.restaurantId, params.primaryDinerId, cleanSource]
      );

      return {
        ok: true,
        withdrawnAt: new Date(res.rows[0]!.withdrawn_at).toISOString(),
      };
    });
  }

  getPrivacyNotice(): PrivacyNoticeDto {
    return {
      billRetentionMonths: 72,
      backupRetentionDays: 30,
      auditRetentionDays: 365,
      allergyDeletionNotice:
        "Active allergy details are deleted when an order is served or cancelled. Provider-side allergy deletion in backups or external AI providers is not promised until Supabase and AI provider terms are verified.",
      prototypeDataNotice:
        "Pitch prototype uses dummy data only; no real customer allergy data should be entered.",
    };
  }
}
