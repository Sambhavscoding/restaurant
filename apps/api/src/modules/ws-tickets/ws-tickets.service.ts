import crypto from "node:crypto";
import type { Pool } from "pg";
import type { StaffRole, WsTicketResponse } from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";

export const WS_TICKET_TTL_SECONDS = 60;
export const MAX_WS_TICKETS_PER_ACTOR_PER_MIN = 20;
export const MAX_WS_TICKETS_PER_IP_PER_MIN = 120;
const RATE_WINDOW_MS = 60_000;

export class WsTicketError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "WsTicketError";
  }
}

export interface ConsumedWsTicket {
  actorType: "staff" | "guest";
  restaurantId: string;
  role: StaffRole | "guest";
  staffId: string | null;
  staffSessionId: string | null;
  tableSessionId: string | null;
  tableId: string | null;
  sessionExpiresAt: Date | null;
}

export interface ActiveWsSessionStatus {
  sessionKind: "staff" | "guest";
  sessionId: string;
  isActive: boolean;
}

interface ConsumeWsTicketRow {
  actor_type: "staff" | "guest";
  restaurant_id: string;
  role: StaffRole | "guest";
  staff_id: string | null;
  staff_session_id: string | null;
  table_session_id: string | null;
  table_id: string | null;
  session_expires_at: Date | null;
}

interface CheckActiveRow {
  session_kind: "staff" | "guest";
  session_id: string;
  is_active: boolean;
}

export type IssueWsTicketInput =
  | {
      actorType: "staff";
      restaurantId: string;
      role: StaffRole;
      staffId: string;
      staffSessionId: string;
      ip: string;
    }
  | {
      actorType: "guest";
      restaurantId: string;
      tableSessionId: string;
      tableId: string;
      ip: string;
    };

export function hashWsTicket(ticket: string): string {
  return crypto.createHash("sha256").update(ticket, "utf8").digest("hex");
}

class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();

  consume(key: string, limit: number, nowMs: number): boolean {
    const cutoff = nowMs - RATE_WINDOW_MS;
    const existing = this.buckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
      this.buckets.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    this.buckets.set(key, recent);
    if (this.buckets.size > 5000) {
      this.prune(cutoff);
    }
    return true;
  }

  private prune(cutoff: number): void {
    for (const [k, timestamps] of this.buckets.entries()) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, recent);
      }
    }
  }
}

export class WsTicketsService {
  private readonly actorLimiter = new SlidingWindowLimiter();
  private readonly ipLimiter = new SlidingWindowLimiter();

  constructor(private readonly pool: Pick<Pool, "connect" | "query">) {}

  async issueTicket(input: IssueWsTicketInput): Promise<WsTicketResponse> {
    const nowMs = Date.now();
    const actorKey =
      input.actorType === "staff"
        ? `staff:${input.restaurantId}:${input.staffId}`
        : `guest:${input.restaurantId}:${input.tableSessionId}`;
    const ipKey = `ip:${input.ip || "unknown"}`;

    if (!this.actorLimiter.consume(actorKey, MAX_WS_TICKETS_PER_ACTOR_PER_MIN, nowMs)) {
      throw new WsTicketError(
        429,
        "WS_TICKET_RATE_LIMITED",
        "Too many live connection attempts. Please wait a moment."
      );
    }

    if (!this.ipLimiter.consume(ipKey, MAX_WS_TICKETS_PER_IP_PER_MIN, nowMs)) {
      throw new WsTicketError(
        429,
        "WS_TICKET_IP_RATE_LIMITED",
        "Too many live connection attempts from this network. Please wait a moment."
      );
    }

    const ticket = crypto.randomBytes(32).toString("base64url");
    const tokenHash = hashWsTicket(ticket);
    const expiresAt = new Date(nowMs + WS_TICKET_TTL_SECONDS * 1000);

    await withTenantTransaction(this.pool, input.restaurantId, async (client) => {
      await client.query(
        `INSERT INTO ws_tickets (
           restaurant_id,
           token_hash,
           actor_type,
           role,
           staff_id,
           staff_session_id,
           table_session_id,
           table_id,
           expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          input.restaurantId,
          tokenHash,
          input.actorType,
          input.actorType === "staff" ? input.role : "guest",
          input.actorType === "staff" ? input.staffId : null,
          input.actorType === "staff" ? input.staffSessionId : null,
          input.actorType === "guest" ? input.tableSessionId : null,
          input.actorType === "guest" ? input.tableId : null,
          expiresAt,
        ]
      );
    });

    return {
      ticket,
      expiresAt: expiresAt.toISOString(),
      actorType: input.actorType,
    };
  }

  async consumeTicket(ticket: string): Promise<ConsumedWsTicket | null> {
    if (!ticket || typeof ticket !== "string" || ticket.length < 16 || ticket.length > 256) {
      return null;
    }

    const tokenHash = hashWsTicket(ticket);
    const result = await this.pool.query<ConsumeWsTicketRow>(
      "SELECT * FROM app.consume_ws_ticket($1)",
      [tokenHash]
    );

    const row = result.rows[0];
    if (!row) return null;

    return {
      actorType: row.actor_type,
      restaurantId: row.restaurant_id,
      role: row.role,
      staffId: row.staff_id,
      staffSessionId: row.staff_session_id,
      tableSessionId: row.table_session_id,
      tableId: row.table_id,
      sessionExpiresAt: row.session_expires_at ? new Date(row.session_expires_at) : null,
    };
  }

  async checkActiveSessions(
    staffSessionIds: string[],
    tableSessionIds: string[]
  ): Promise<ActiveWsSessionStatus[]> {
    if (staffSessionIds.length === 0 && tableSessionIds.length === 0) {
      return [];
    }

    const result = await this.pool.query<CheckActiveRow>(
      "SELECT * FROM app.check_active_ws_sessions($1::uuid[], $2::uuid[])",
      [staffSessionIds, tableSessionIds]
    );

    return result.rows.map((row) => ({
      sessionKind: row.session_kind,
      sessionId: row.session_id,
      isActive: row.is_active,
    }));
  }

  async cleanupExpiredTickets(): Promise<number> {
    const result = await this.pool.query<{ cleanup_expired_ws_tickets: number }>(
      "SELECT app.cleanup_expired_ws_tickets() AS cleanup_expired_ws_tickets"
    );
    return result.rows[0]?.cleanup_expired_ws_tickets ?? 0;
  }
}
