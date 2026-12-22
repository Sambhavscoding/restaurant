import type { Pool } from "pg";
import type { GuestJoinInfoResponse, GuestJoinResponse, GuestSessionDto } from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";
import { logSecurityEvent } from "../../security/security-log.js";
import {
  generateOpaqueToken,
  GuestCryptoError,
  hashOpaqueToken,
  hashPhoneForRestaurant,
  normalizePhoneNumber,
} from "./guest-crypto.js";
import type { TableSessionEventListener } from "../tables/table-sessions.service.js";

export class GuestJoinError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

interface QrLookupRow {
  restaurant_id: string;
  restaurant_name: string;
  restaurant_slug: string;
  table_id: string;
  table_number: string;
  table_status: GuestJoinInfoResponse["tableStatus"];
  table_is_active: boolean;
  active_session_id: string | null;
  has_controller: boolean;
  control_claim_expires_at: Date | null;
  join_locked_at: Date | null;
}

const DEVICE_MAX_WRONG_ATTEMPTS = 5;
const TABLE_MAX_WRONG_ATTEMPTS = 15;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const IP_MAX_JOIN_ATTEMPTS_PER_WINDOW = 40;
const IP_MAX_DEVICE_MINTS_PER_WINDOW = 60;
const MAX_RATE_MAP_KEYS = 5000;

export const PHONE_UNVERIFIED_NOTICE =
  "Your phone number is used for visit and loyalty matching only and is not verified.";

export class GuestJoinService {
  private readonly ipJoinHits = new Map<string, number[]>();
  private readonly ipDeviceMintHits = new Map<string, number[]>();

  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly phoneHmacSecret: string,
    private readonly events: TableSessionEventListener = {}
  ) {}

  private checkSlidingIpLimit(
    store: Map<string, number[]>,
    ipHash: string,
    limit: number,
    code: string,
    message: string
  ): void {
    const now = Date.now();
    const cutoff = now - ATTEMPT_WINDOW_MS;
    const recent = (store.get(ipHash) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
      store.set(ipHash, recent);
      throw new GuestJoinError(code, message, 429);
    }
    recent.push(now);
    store.set(ipHash, recent);
    if (store.size > MAX_RATE_MAP_KEYS) {
      for (const [key, timestamps] of store.entries()) {
        const active = timestamps.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          store.delete(key);
        } else {
          store.set(key, active);
        }
      }
      if (store.size > MAX_RATE_MAP_KEYS) {
        const excess = store.size - MAX_RATE_MAP_KEYS;
        let removed = 0;
        for (const key of store.keys()) {
          store.delete(key);
          removed += 1;
          if (removed >= excess) break;
        }
      }
    }
  }

  checkDeviceMintRateLimit(ip: string): void {
    const ipHash = hashOpaqueToken(ip || "unknown");
    this.checkSlidingIpLimit(
      this.ipDeviceMintHits,
      ipHash,
      IP_MAX_DEVICE_MINTS_PER_WINDOW,
      "TOO_MANY_DEVICE_REQUESTS",
      "Too many device initialization requests from this network. Please wait a moment."
    );
  }

  private async lookupTableByQr(qrToken: string): Promise<QrLookupRow> {
    const clean = qrToken.trim();
    if (!clean) {
      throw new GuestJoinError("INVALID_QR", "Table QR token is required.", 400);
    }
    const res = await this.pool.query<QrLookupRow>(
      "SELECT * FROM app.lookup_table_by_qr_token($1)",
      [clean]
    );
    const row = res.rows[0];
    if (!row || !row.table_is_active) {
      throw new GuestJoinError("TABLE_NOT_FOUND", "This QR code is not active.", 404);
    }
    return row;
  }

  async getJoinInfo(qrToken: string): Promise<GuestJoinInfoResponse> {
    const row = await this.lookupTableByQr(qrToken);
    const claimWindowOpen =
      row.active_session_id !== null &&
      !row.has_controller &&
      row.control_claim_expires_at !== null &&
      new Date(row.control_claim_expires_at).getTime() > Date.now();

    return {
      restaurantId: row.restaurant_id,
      restaurantName: row.restaurant_name,
      restaurantSlug: row.restaurant_slug,
      tableId: row.table_id,
      tableNumber: row.table_number,
      tableStatus: row.table_status,
      sessionActive: row.active_session_id !== null,
      hasController: row.has_controller,
      claimWindowOpen,
      controlClaimExpiresAt: row.control_claim_expires_at
        ? new Date(row.control_claim_expires_at).toISOString()
        : null,
      isLocked: row.join_locked_at !== null,
      phoneNotice: PHONE_UNVERIFIED_NOTICE,
    };
  }

  async joinTable(input: {
    qrToken: string;
    code: string;
    phone: string;
    deviceId: string;
    ip: string;
  }): Promise<GuestJoinResponse & { guestToken: string }> {
    const ipHash = hashOpaqueToken(input.ip || "unknown");
    this.checkSlidingIpLimit(
      this.ipJoinHits,
      ipHash,
      IP_MAX_JOIN_ATTEMPTS_PER_WINDOW,
      "IP_RATE_LIMITED",
      "Too many join attempts from this network. Please wait and try again."
    );

    const code = input.code.trim();
    if (!/^\d{4}$/.test(code)) {
      throw new GuestJoinError("INVALID_CODE_FORMAT", "Enter the 4-digit table code.", 400);
    }

    const qrRow = await this.lookupTableByQr(input.qrToken);
    if (!qrRow.active_session_id) {
      throw new GuestJoinError(
        "NO_ACTIVE_SESSION",
        "This table does not have an active dining session yet. Ask your waiter to seat you.",
        409
      );
    }

    const deviceHash = hashOpaqueToken(input.deviceId);
    const restaurantId = qrRow.restaurant_id;
    const sessionId = qrRow.active_session_id;

    let lockedAlertTriggered = false;

    const outcome = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const sessRes = await client.query<{
        id: string;
        table_id: string;
        join_code: string;
        status: "active" | "closed";
        primary_diner_id: string | null;
        controller_token_hash: string | null;
        controller_revoked_at: Date | null;
        control_claim_expires_at: Date | null;
        join_locked_at: Date | null;
      }>(
        `SELECT id, table_id, join_code, status, primary_diner_id,
                controller_token_hash, controller_revoked_at, control_claim_expires_at,
                join_locked_at
         FROM table_sessions
         WHERE id = $1
         FOR UPDATE`,
        [sessionId]
      );
      const session = sessRes.rows[0];
      if (!session || session.status !== "active" || session.table_id !== qrRow.table_id) {
        throw new GuestJoinError(
          "SESSION_UNAVAILABLE",
          "This table session is no longer active. Please scan the current table QR.",
          409
        );
      }

      if (session.join_locked_at !== null) {
        throw new GuestJoinError(
          "TABLE_JOIN_LOCKED",
          "New joins to this table are locked due to too many wrong attempts. Ask your waiter for a new code.",
          423
        );
      }

      const windowStart = new Date(Date.now() - ATTEMPT_WINDOW_MS);
      const countsRes = await client.query<{
        device_count: string | number;
        table_count: string | number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE device_hash = $2)::int AS device_count,
           COUNT(*)::int AS table_count
         FROM table_join_attempts
         WHERE table_session_id = $1 AND attempted_at >= $3`,
        [session.id, deviceHash, windowStart]
      );
      const deviceCount = Number(countsRes.rows[0]?.device_count ?? 0);
      const tableCount = Number(countsRes.rows[0]?.table_count ?? 0);

      if (tableCount >= TABLE_MAX_WRONG_ATTEMPTS) {
        await client.query(
          `UPDATE table_sessions
           SET join_locked_at = now(),
               join_alert_acknowledged_at = NULL,
               join_alert_acknowledged_by = NULL
           WHERE id = $1`,
          [session.id]
        );
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, action, target_type, target_id, reason)
           VALUES ($1, 'system', 'table_session.join_locked', 'table_session', $2, '15 wrong join attempts in 15 minutes')`,
          [restaurantId, session.id]
        );
        lockedAlertTriggered = true;
        return {
          error: new GuestJoinError(
            "TABLE_JOIN_LOCKED",
            "New joins to this table are locked due to too many wrong attempts. Ask your waiter for help.",
            423
          ),
        };
      }

      if (deviceCount >= DEVICE_MAX_WRONG_ATTEMPTS) {
        throw new GuestJoinError(
          "DEVICE_LOCKED",
          "Too many wrong attempts from this device. Please wait 15 minutes or ask your waiter.",
          429
        );
      }

      // Wrong code: record hashed device/IP only (never store entered code)
      if (code !== session.join_code.trim()) {
        await client.query(
          `INSERT INTO table_join_attempts (restaurant_id, table_session_id, device_hash, ip_hash)
           VALUES ($1, $2, $3, $4)`,
          [restaurantId, session.id, deviceHash, ipHash]
        );
        const nextTableCount = tableCount + 1;
        if (nextTableCount >= TABLE_MAX_WRONG_ATTEMPTS) {
          await client.query(
            `UPDATE table_sessions
             SET join_locked_at = now(),
                 join_alert_acknowledged_at = NULL,
                 join_alert_acknowledged_by = NULL
             WHERE id = $1`,
            [session.id]
          );
          await client.query(
            `INSERT INTO audit_events (restaurant_id, actor_type, action, target_type, target_id, reason)
             VALUES ($1, 'system', 'table_session.join_locked', 'table_session', $2, '15 wrong join attempts in 15 minutes')`,
            [restaurantId, session.id]
          );
          lockedAlertTriggered = true;
        }
        return {
          error: new GuestJoinError("WRONG_JOIN_CODE", "Incorrect 4-digit table code.", 401),
        };
      }

      // Correct code: clear this device's wrong attempts for the session
      await client.query(
        `DELETE FROM table_join_attempts
         WHERE table_session_id = $1 AND device_hash = $2`,
        [session.id, deviceHash]
      );

      // Single-controller enforcement: only one device may control the session at a time.
      const hasActiveController =
        session.controller_token_hash !== null && session.controller_revoked_at === null;
      if (hasActiveController) {
        throw new GuestJoinError(
          "TABLE_ALREADY_CONTROLLED",
          "This table is already being ordered by another guest. Please ask them or call a waiter.",
          409
        );
      }

      // If controller was revoked, a valid open claim window is required to claim control.
      if (session.controller_revoked_at !== null) {
        const windowValid =
          session.control_claim_expires_at !== null &&
          new Date(session.control_claim_expires_at).getTime() > Date.now();
        if (!windowValid) {
          throw new GuestJoinError(
            "CONTROL_CLAIM_CLOSED",
            "Control claim window is closed or expired. Please ask your waiter to reopen it.",
            409
          );
        }
      }

      // Phone number is required from the controlling guest (never logged).
      let normalized: { e164: string; last4: string };
      try {
        normalized = normalizePhoneNumber(input.phone ?? "");
      } catch (err) {
        if (err instanceof GuestCryptoError) {
          throw new GuestJoinError(err.code, err.message, err.statusCode);
        }
        throw err;
      }

      const phoneHash = hashPhoneForRestaurant(
        normalized.e164,
        restaurantId,
        this.phoneHmacSecret
      );
      const dinerRes = await client.query<{ id: string }>(
        `INSERT INTO primary_diners (restaurant_id, phone_hash, phone_last4)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id, phone_hash)
         DO UPDATE SET phone_last4 = EXCLUDED.phone_last4
         RETURNING id`,
        [restaurantId, phoneHash, normalized.last4]
      );
      const claimedDinerId = dinerRes.rows[0].id;
      const primaryDinerChanged =
        session.primary_diner_id !== null && session.primary_diner_id !== claimedDinerId;

      const guestToken = generateOpaqueToken();
      const guestTokenHash = hashOpaqueToken(guestToken);

      await client.query(
        `UPDATE table_sessions
         SET primary_diner_id = $2,
             controller_token_hash = $3,
             controller_claimed_at = now(),
             controller_revoked_at = NULL,
             control_claim_expires_at = NULL
         WHERE id = $1`,
        [session.id, claimedDinerId, guestTokenHash]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, action, target_type, target_id, reason)
         VALUES ($1, 'guest', 'table_session.controller_claimed', 'table_session', $2, $3)`,
        [
          restaurantId,
          session.id,
          primaryDinerChanged
            ? `Controller claimed; primary diner changed to ****${normalized.last4}`
            : `Controller claimed (****${normalized.last4})`,
        ]
      );

      return {
        result: {
          guestToken,
          primaryDinerChanged,
          guestSession: {
            restaurantId,
            tableSessionId: session.id,
            tableId: qrRow.table_id,
            tableNumber: qrRow.table_number,
            primaryDinerId: claimedDinerId,
          } satisfies GuestSessionDto,
        },
      };
    });

    if ("error" in outcome) {
      if (lockedAlertTriggered && this.events.onTableJoinLocked) {
        logSecurityEvent({
          event: "guest_table_locked",
          ip: input.ip,
          actorType: "guest",
          restaurantId,
          route: "POST /api/guest/join",
          outcome: "table_join_locked",
        });
        await this.events.onTableJoinLocked({
          restaurantId,
          tableId: qrRow.table_id,
          tableNumber: qrRow.table_number,
          tableSessionId: sessionId,
        });
      }
      throw outcome.error;
    }

    return outcome.result;
  }
}
