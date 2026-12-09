import type { Pool } from "pg";
import type {
  ServiceRequestDto,
  ServiceRequestType,
  StaffRole,
} from "@restaurant/shared";
import { withTenantTransaction } from "../../db/tenant-context.js";

export class ServiceRequestError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

export interface ServiceRequestEventListener {
  onServiceRequestCreated?: (event: ServiceRequestDto) => void | Promise<void>;
  onServiceRequestEscalated?: (event: {
    id: string;
    restaurantId: string;
    tableSessionId: string;
    requestType: ServiceRequestType;
  }) => void | Promise<void>;
  onServiceRequestResolved?: (event: ServiceRequestDto) => void | Promise<void>;
}

interface ServiceRequestJoinedRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  table_id: string;
  table_number: string;
  assigned_waiter_id: string | null;
  request_type: ServiceRequestType;
  status: "open" | "escalated" | "resolved";
  escalate_at: Date;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  escalated_at: Date | null;
  resolved_at: Date | null;
  created_at: Date;
}

const VALID_REQUEST_TYPES = new Set<ServiceRequestType>([
  "call_waiter",
  "water",
  "tissues",
  "cutlery",
  "cleaning",
]);

function mapServiceRequestRow(row: ServiceRequestJoinedRow): ServiceRequestDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableSessionId: row.table_session_id,
    tableId: row.table_id,
    tableNumber: row.table_number,
    requestType: row.request_type,
    status: row.status,
    escalateAt: new Date(row.escalate_at).toISOString(),
    acknowledgedAt: row.acknowledged_at
      ? new Date(row.acknowledged_at).toISOString()
      : null,
    acknowledgedBy: row.acknowledged_by,
    escalatedAt: row.escalated_at ? new Date(row.escalated_at).toISOString() : null,
    resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export class ServiceRequestsService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly events: ServiceRequestEventListener = {}
  ) {}

  async createRequest(
    restaurantId: string,
    tableSessionId: string,
    requestType: ServiceRequestType
  ): Promise<ServiceRequestDto> {
    if (!VALID_REQUEST_TYPES.has(requestType)) {
      throw new ServiceRequestError("INVALID_REQUEST_TYPE", "Invalid service request type.", 400);
    }

    const created = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const outletRes = await client.query<{ service_escalation_seconds: number }>(
        `SELECT service_escalation_seconds FROM outlets ORDER BY created_at ASC LIMIT 1`
      );
      const waitSeconds = Number(outletRes.rows[0]?.service_escalation_seconds ?? 120);
      const escalateAt = new Date(Date.now() + waitSeconds * 1000);

      const ins = await client.query<{ id: string }>(
        `INSERT INTO service_requests (restaurant_id, table_session_id, request_type, status, escalate_at)
         VALUES ($1, $2, $3, 'open', $4)
         RETURNING id`,
        [restaurantId, tableSessionId, requestType, escalateAt]
      );

      const joined = await client.query<ServiceRequestJoinedRow>(
        `SELECT sr.id, sr.restaurant_id, sr.table_session_id,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                sr.request_type, sr.status, sr.escalate_at,
                sr.acknowledged_at, sr.acknowledged_by, sr.escalated_at,
                sr.resolved_at, sr.created_at
         FROM service_requests sr
         JOIN table_sessions ts ON ts.restaurant_id = sr.restaurant_id AND ts.id = sr.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         WHERE sr.id = $1`,
        [ins.rows[0].id]
      );
      return mapServiceRequestRow(joined.rows[0]);
    });

    if (this.events.onServiceRequestCreated) {
      await this.events.onServiceRequestCreated(created);
    }
    return created;
  }

  /**
   * Conditional atomic escalation sweep across all restaurants.
   * Safe under concurrent sweeps/instances: only rows with status='open',
   * acknowledged_at IS NULL, and escalated_at IS NULL are updated.
   */
  async sweepDueEscalations(): Promise<number> {
    const res = await this.pool.query<{
      id: string;
      restaurant_id: string;
      table_session_id: string;
      request_type: ServiceRequestType;
    }>(`SELECT * FROM app.sweep_due_service_escalations()`);

    for (const row of res.rows) {
      if (this.events.onServiceRequestEscalated) {
        await this.events.onServiceRequestEscalated({
          id: row.id,
          restaurantId: row.restaurant_id,
          tableSessionId: row.table_session_id,
          requestType: row.request_type,
        });
      }
    }
    return res.rows.length;
  }

  async listGuestRequests(
    restaurantId: string,
    tableSessionId: string
  ): Promise<ServiceRequestDto[]> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<ServiceRequestJoinedRow>(
        `SELECT sr.id, sr.restaurant_id, sr.table_session_id,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                sr.request_type, sr.status, sr.escalate_at,
                sr.acknowledged_at, sr.acknowledged_by, sr.escalated_at,
                sr.resolved_at, sr.created_at
         FROM service_requests sr
         JOIN table_sessions ts ON ts.restaurant_id = sr.restaurant_id AND ts.id = sr.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         WHERE sr.table_session_id = $1
         ORDER BY sr.created_at DESC`,
        [tableSessionId]
      );
      return res.rows.map(mapServiceRequestRow);
    });
  }

  /**
   * Lists open/escalated requests for staff. Runs an on-read escalation sweep first
   * as a backup when the background timer was asleep.
   */
  async listStaffRequests(
    restaurantId: string,
    staffId: string,
    role: StaffRole
  ): Promise<ServiceRequestDto[]> {
    await this.sweepDueEscalations();

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<ServiceRequestJoinedRow>(
        `SELECT sr.id, sr.restaurant_id, sr.table_session_id,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                sr.request_type, sr.status, sr.escalate_at,
                sr.acknowledged_at, sr.acknowledged_by, sr.escalated_at,
                sr.resolved_at, sr.created_at
         FROM service_requests sr
         JOIN table_sessions ts ON ts.restaurant_id = sr.restaurant_id AND ts.id = sr.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         WHERE sr.status IN ('open', 'escalated')
           AND (
             $1 = 'admin'
             OR sr.status = 'escalated'
             OR t.assigned_waiter_id = $2
           )
         ORDER BY (sr.status = 'escalated') DESC, sr.created_at ASC`,
        [role, staffId]
      );
      return res.rows.map(mapServiceRequestRow);
    });
  }

  async acknowledgeRequest(
    restaurantId: string,
    actorStaffId: string,
    role: StaffRole,
    requestId: string
  ): Promise<ServiceRequestDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<ServiceRequestJoinedRow>(
        `SELECT sr.id, sr.restaurant_id, sr.table_session_id,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                sr.request_type, sr.status, sr.escalate_at,
                sr.acknowledged_at, sr.acknowledged_by, sr.escalated_at,
                sr.resolved_at, sr.created_at
         FROM service_requests sr
         JOIN table_sessions ts ON ts.restaurant_id = sr.restaurant_id AND ts.id = sr.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         WHERE sr.id = $1
         FOR UPDATE OF sr`,
        [requestId]
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceRequestError("REQUEST_NOT_FOUND", "Service request not found.", 404);
      }
      if (role !== "admin" && row.status !== "escalated" && row.assigned_waiter_id !== actorStaffId) {
        throw new ServiceRequestError("FORBIDDEN", "Not assigned to this table.", 403);
      }

      const upd = await client.query<{ acknowledged_at: Date }>(
        `UPDATE service_requests
         SET acknowledged_at = COALESCE(acknowledged_at, now()),
             acknowledged_by = COALESCE(acknowledged_by, $2)
         WHERE id = $1
         RETURNING acknowledged_at`,
        [requestId, actorStaffId]
      );

      row.acknowledged_at = upd.rows[0].acknowledged_at;
      row.acknowledged_by = row.acknowledged_by ?? actorStaffId;
      return mapServiceRequestRow(row);
    });
  }

  async resolveRequest(
    restaurantId: string,
    actorStaffId: string,
    role: StaffRole,
    requestId: string
  ): Promise<ServiceRequestDto> {
    const resolved = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<ServiceRequestJoinedRow>(
        `SELECT sr.id, sr.restaurant_id, sr.table_session_id,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                sr.request_type, sr.status, sr.escalate_at,
                sr.acknowledged_at, sr.acknowledged_by, sr.escalated_at,
                sr.resolved_at, sr.created_at
         FROM service_requests sr
         JOIN table_sessions ts ON ts.restaurant_id = sr.restaurant_id AND ts.id = sr.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         WHERE sr.id = $1
         FOR UPDATE OF sr`,
        [requestId]
      );
      const row = res.rows[0];
      if (!row) {
        throw new ServiceRequestError("REQUEST_NOT_FOUND", "Service request not found.", 404);
      }
      if (role !== "admin" && row.status !== "escalated" && row.assigned_waiter_id !== actorStaffId) {
        throw new ServiceRequestError("FORBIDDEN", "Not assigned to this table.", 403);
      }

      const upd = await client.query<{ resolved_at: Date }>(
        `UPDATE service_requests
         SET status = 'resolved',
             resolved_at = now(),
             resolved_by = $2
         WHERE id = $1
         RETURNING resolved_at`,
        [requestId, actorStaffId]
      );
      row.status = "resolved";
      row.resolved_at = upd.rows[0].resolved_at;
      return mapServiceRequestRow(row);
    });

    if (this.events.onServiceRequestResolved) {
      await this.events.onServiceRequestResolved(resolved);
    }
    return resolved;
  }
}
