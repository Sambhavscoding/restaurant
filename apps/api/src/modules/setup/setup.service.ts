import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import type {
  CreateTableRequest,
  OutletDto,
  TableDto,
  TableStatus,
  UpdateOutletRequest,
  UpdateTableRequest,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";

export class SetupServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

interface OutletRow {
  id: string;
  restaurant_id: string;
  restaurant_name?: string;
  name: string;
  gst_rate_bps: number;
  ai_chat_enabled?: boolean;
  timezone?: string;
  is_active: boolean;
  updated_at: Date;
}

interface TableRow {
  id: string;
  restaurant_id: string;
  outlet_id: string;
  table_number: string;
  qr_token: string;
  status: TableStatus;
  assigned_waiter_id: string | null;
  assigned_waiter_name: string | null;
  is_active: boolean;
  deactivated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function generateQrToken(): string {
  return randomBytes(24).toString("base64url");
}

const GST_PROTOTYPE_NOTICE = "dummy value, to be confirmed";

function mapOutletRow(row: OutletRow, activeTableCount: number): OutletDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    ...(row.restaurant_name ? { restaurantName: row.restaurant_name } : {}),
    name: row.name,
    activeTableCount,
    gstRateBps: Number(row.gst_rate_bps ?? 500),
    gstNotice: GST_PROTOTYPE_NOTICE,
    aiChatEnabled: row.ai_chat_enabled !== false,
    timezone: row.timezone ?? "Asia/Kolkata",
    isActive: row.is_active,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapTableRow(row: TableRow): TableDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    outletId: row.outlet_id,
    tableNumber: row.table_number,
    qrToken: row.qr_token,
    status: row.status,
    assignedWaiterId: row.assigned_waiter_id,
    assignedWaiterName: row.assigned_waiter_name,
    isActive: row.is_active,
    deactivatedAt: row.deactivated_at ? new Date(row.deactivated_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export class SetupService {
  constructor(private readonly pool: Pick<Pool, "connect" | "query">) {}

  private async getActiveTableCount(client: QueryableClient, outletId: string): Promise<number> {
    const res = await client.query<{ active_count: string | number }>(
      `SELECT COUNT(*)::int AS active_count
       FROM tables
       WHERE outlet_id = $1 AND is_active = true`,
      [outletId]
    );
    return Number(res.rows[0]?.active_count ?? 0);
  }

  private async assertActiveWaiter(
    client: QueryableClient,
    waiterId: string
  ): Promise<void> {
    const res = await client.query<{ id: string; role: string; is_active: boolean }>(
      `SELECT id, role, is_active
       FROM staff_memberships
       WHERE id = $1`,
      [waiterId]
    );
    const row = res.rows[0];
    if (!row || !row.is_active || row.role !== "waiter") {
      throw new SetupServiceError(
        "INVALID_WAITER",
        "Assigned waiter must be an active staff member with the waiter role in this restaurant.",
        400
      );
    }
  }

  private async getSingleOutlet(client: QueryableClient): Promise<OutletRow> {
    const res = await client.query<OutletRow>(
      `SELECT o.id, o.restaurant_id, r.name AS restaurant_name, o.name, o.gst_rate_bps,
              r.ai_chat_enabled, r.timezone, o.is_active, o.updated_at
       FROM outlets o
       JOIN restaurants r ON r.id = o.restaurant_id
       ORDER BY o.created_at ASC
       LIMIT 1`
    );
    const row = res.rows[0];
    if (!row) {
      throw new SetupServiceError("OUTLET_NOT_FOUND", "Restaurant outlet not found.", 404);
    }
    return row;
  }

  async getOutletAndTables(
    restaurantId: string
  ): Promise<{ outlet: OutletDto; tables: TableDto[] }> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const outletRow = await this.getSingleOutlet(client);
      const activeCount = await this.getActiveTableCount(client, outletRow.id);
      const tablesRes = await client.query<TableRow>(
        `SELECT t.id, t.restaurant_id, t.outlet_id, t.table_number, t.qr_token, t.status,
                t.assigned_waiter_id, s.display_name AS assigned_waiter_name,
                t.is_active, t.deactivated_at, t.created_at, t.updated_at
         FROM tables t
         LEFT JOIN staff_memberships s
           ON s.restaurant_id = t.restaurant_id AND s.id = t.assigned_waiter_id
         WHERE t.outlet_id = $1
         ORDER BY t.is_active DESC, t.table_number ASC`,
        [outletRow.id]
      );
      return {
        outlet: mapOutletRow(outletRow, activeCount),
        tables: tablesRes.rows.map(mapTableRow),
      };
    });
  }

  async updateOutlet(
    restaurantId: string,
    actorStaffId: string,
    input: UpdateOutletRequest
  ): Promise<OutletDto> {
    const name = input.name.trim();
    if (!name || name.length > 120) {
      throw new SetupServiceError(
        "INVALID_OUTLET_NAME",
        "Outlet name must be between 1 and 120 characters.",
        400
      );
    }

    let nextGstRateBps: number | undefined;
    if (input.gstRateBps !== undefined) {
      const parsed = Number(input.gstRateBps);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2800) {
        throw new SetupServiceError(
          "INVALID_GST_RATE",
          "gstRateBps must be an integer between 0 and 2800 (0% to 28%).",
          400
        );
      }
      nextGstRateBps = parsed;
    }

    let nextTimezone: string | undefined;
    if (input.timezone !== undefined) {
      const tz = input.timezone.trim();
      try {
        Intl.DateTimeFormat(undefined, { timeZone: tz });
      } catch {
        throw new SetupServiceError(
          "INVALID_TIMEZONE",
          `Invalid IANA timezone "${tz}".`,
          400
        );
      }
      nextTimezone = tz;
    }

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const outletRow = await this.getSingleOutlet(client);
      const gstToSave = nextGstRateBps ?? Number(outletRow.gst_rate_bps ?? 500);
      const nextAiEnabled =
        input.aiChatEnabled !== undefined
          ? Boolean(input.aiChatEnabled)
          : outletRow.ai_chat_enabled !== false;
      const tzToSave = nextTimezone ?? outletRow.timezone ?? "Asia/Kolkata";

      const updated = await client.query<OutletRow>(
        `UPDATE outlets
         SET name = $2, gst_rate_bps = $3, updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, name, gst_rate_bps, is_active, updated_at`,
        [outletRow.id, name, gstToSave]
      );

      if (input.aiChatEnabled !== undefined || nextTimezone !== undefined) {
        await client.query(
          `UPDATE restaurants
           SET ai_chat_enabled = $2, timezone = $3, updated_at = now()
           WHERE id = $1`,
          [restaurantId, nextAiEnabled, tzToSave]
        );
      }

      if (
        input.aiChatEnabled !== undefined &&
        nextAiEnabled !== (outletRow.ai_chat_enabled !== false)
      ) {
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
           VALUES ($1, 'staff', $2, 'restaurant.ai_chat_toggled', 'restaurant', $1, $3)`,
          [restaurantId, actorStaffId, nextAiEnabled ? "AI chat enabled" : "AI chat disabled"]
        );
      }

      const activeCount = await this.getActiveTableCount(client, outletRow.id);

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'outlet.updated', 'outlet', $3)`,
        [restaurantId, actorStaffId, outletRow.id]
      );

      return mapOutletRow(
        {
          ...updated.rows[0],
          ai_chat_enabled: nextAiEnabled,
          timezone: tzToSave,
        },
        activeCount
      );
    });
  }

  async createTable(
    restaurantId: string,
    actorStaffId: string,
    input: CreateTableRequest
  ): Promise<TableDto> {
    const tableNumber = input.tableNumber.trim();
    if (!tableNumber || tableNumber.length > 32) {
      throw new SetupServiceError(
        "INVALID_TABLE_NUMBER",
        "Table number must be between 1 and 32 characters.",
        400
      );
    }
    const waiterId = input.assignedWaiterId ? input.assignedWaiterId.trim() : null;

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const outletRow = await this.getSingleOutlet(client);
      if (waiterId) {
        await this.assertActiveWaiter(client, waiterId);
      }

      const existing = await client.query<{ id: string }>(
        `SELECT id FROM tables WHERE table_number = $1`,
        [tableNumber]
      );
      if (existing.rows[0]) {
        throw new SetupServiceError(
          "TABLE_EXISTS",
          `Table "${tableNumber}" already exists in this restaurant.`,
          409
        );
      }

      const qrToken = generateQrToken();
      const inserted = await client.query<TableRow>(
        `INSERT INTO tables (restaurant_id, outlet_id, table_number, qr_token, assigned_waiter_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [restaurantId, outletRow.id, tableNumber, qrToken, waiterId]
      );
      const created = inserted.rows[0];

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table.created', 'table', $3)`,
        [restaurantId, actorStaffId, created.id]
      );

      if (waiterId) {
        const waiterRes = await client.query<{ display_name: string }>(
          `SELECT display_name FROM staff_memberships WHERE id = $1`,
          [waiterId]
        );
        created.assigned_waiter_name = waiterRes.rows[0]?.display_name ?? null;
      }

      return mapTableRow(created);
    });
  }

  async updateTable(
    restaurantId: string,
    actorStaffId: string,
    tableId: string,
    input: UpdateTableRequest
  ): Promise<TableDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const currentRes = await client.query<TableRow>(
        `SELECT id, restaurant_id, outlet_id, table_number, qr_token, status,
                assigned_waiter_id, NULL::text AS assigned_waiter_name,
                is_active, deactivated_at, created_at, updated_at
         FROM tables
         WHERE id = $1`,
        [tableId]
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new SetupServiceError("TABLE_NOT_FOUND", "Table not found.", 404);
      }

      const nextTableNumber =
        input.tableNumber !== undefined ? input.tableNumber.trim() : current.table_number;
      if (!nextTableNumber || nextTableNumber.length > 32) {
        throw new SetupServiceError(
          "INVALID_TABLE_NUMBER",
          "Table number must be between 1 and 32 characters.",
          400
        );
      }

      const nextWaiterId =
        input.assignedWaiterId !== undefined ? input.assignedWaiterId : current.assigned_waiter_id;

      if (nextWaiterId) {
        await this.assertActiveWaiter(client, nextWaiterId);
      }

      const updatedRes = await client.query<TableRow>(
        `UPDATE tables
         SET table_number = $2, assigned_waiter_id = $3, updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [tableId, nextTableNumber, nextWaiterId]
      );
      const updated = updatedRes.rows[0];

      if (updated.assigned_waiter_id) {
        const waiterRes = await client.query<{ display_name: string }>(
          `SELECT display_name FROM staff_memberships WHERE id = $1`,
          [updated.assigned_waiter_id]
        );
        updated.assigned_waiter_name = waiterRes.rows[0]?.display_name ?? null;
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table.updated', 'table', $3)`,
        [restaurantId, actorStaffId, tableId]
      );

      return mapTableRow(updated);
    });
  }

  async regenerateQrToken(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<TableDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const nextToken = generateQrToken();
      const updatedRes = await client.query<TableRow>(
        `UPDATE tables
         SET qr_token = $2, updated_at = now()
         WHERE id = $1 AND is_active = true
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [tableId, nextToken]
      );
      const updated = updatedRes.rows[0];
      if (!updated) {
        throw new SetupServiceError(
          "TABLE_NOT_FOUND",
          "Active table not found.",
          404
        );
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'table.qr_regenerated', 'table', $3, 'Admin regenerated QR token')`,
        [restaurantId, actorStaffId, tableId]
      );

      return mapTableRow(updated);
    });
  }

  async deactivateTable(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<TableDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const openSession = await client.query<{ id: string }>(
        `SELECT id FROM table_sessions WHERE table_id = $1 AND status = 'active' LIMIT 1`,
        [tableId]
      );
      if (openSession.rows[0]) {
        throw new SetupServiceError(
          "TABLE_HAS_OPEN_SESSION",
          "Cannot deactivate a table while a dining session is active.",
          409
        );
      }

      const updatedRes = await client.query<TableRow>(
        `UPDATE tables
         SET is_active = false, deactivated_at = now(), updated_at = now()
         WHERE id = $1 AND is_active = true
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [tableId]
      );
      const updated = updatedRes.rows[0];
      if (!updated) {
        throw new SetupServiceError(
          "TABLE_NOT_FOUND",
          "Active table not found.",
          404
        );
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table.deactivated', 'table', $3)`,
        [restaurantId, actorStaffId, tableId]
      );

      return mapTableRow(updated);
    });
  }

  async reactivateTable(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<TableDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const updatedRes = await client.query<TableRow>(
        `UPDATE tables
         SET is_active = true, deactivated_at = NULL, updated_at = now()
         WHERE id = $1 AND is_active = false
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [tableId]
      );
      const updated = updatedRes.rows[0];
      if (!updated) {
        throw new SetupServiceError(
          "TABLE_NOT_FOUND",
          "Deactivated table not found.",
          404
        );
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table.reactivated', 'table', $3)`,
        [restaurantId, actorStaffId, tableId]
      );

      return mapTableRow(updated);
    });
  }
}
