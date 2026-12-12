import type { Pool } from "pg";
import type {
  ChangePrimaryDinerRequest,
  ReplaceJoinCodeRequest,
  StaffRole,
  TableDto,
  TableSessionDto,
  TableStatus,
  WaiterTableSummaryDto,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import {
  generateFourDigitCode,
  GuestCryptoError,
  hashPhoneForRestaurant,
  normalizePhoneNumber,
} from "../guest-sessions/guest-crypto.js";

export class TableSessionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

export interface TableSessionEventListener {
  onTableJoinLocked?: (event: {
    restaurantId: string;
    tableId: string;
    tableNumber: string;
    tableSessionId: string;
  }) => void | Promise<void>;
  onTableMoved?: (event: {
    restaurantId: string;
    tableSessionId: string;
    fromTableId: string;
    toTableId: string;
    toTableNumber: string;
    newWaiterId: string | null;
  }) => void | Promise<void>;
  onGuestsDisconnected?: (event: {
    restaurantId: string;
    tableSessionId: string;
    tableId: string;
  }) => void | Promise<void>;
  onTableAllergyHoldChanged?: (event: {
    restaurantId: string;
    tableSessionId: string;
    tableId: string;
    allergyHold: boolean;
  }) => void | Promise<void>;
  onCodeReplaced?: (event: {
    restaurantId: string;
    tableSessionId: string;
    tableId: string;
    disconnectAllGuests: boolean;
  }) => void | Promise<void>;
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

interface TableSessionRow {
  id: string;
  restaurant_id: string;
  table_id: string;
  join_code: string;
  status: "active" | "closed";
  primary_diner_id: string | null;
  controller_token_hash: string | null;
  controller_revoked_at: Date | null;
  control_claim_expires_at: Date | null;
  join_locked_at: Date | null;
  join_alert_acknowledged_at: Date | null;
  join_alert_acknowledged_by: string | null;
  join_alert_acknowledged_by_name?: string | null;
  allergy_hold?: boolean;
  allergy_hold_set_at?: Date | null;
  allergy_hold_cleared_at?: Date | null;
  opened_at: Date;
  closed_at: Date | null;
}

const MAX_CODE_GENERATION_ATTEMPTS = 20;
const CONTROL_CLAIM_WINDOW_MINUTES = 10;

function mapTableRow(row: TableRow): TableDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    outletId: row.outlet_id,
    tableNumber: row.table_number,
    qrToken: row.qr_token,
    status: row.status,
    assignedWaiterId: row.assigned_waiter_id,
    assignedWaiterName: row.assigned_waiter_name ?? null,
    isActive: row.is_active,
    deactivatedAt: row.deactivated_at ? new Date(row.deactivated_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapSessionRow(row: TableSessionRow): TableSessionDto {
  const hasController =
    row.controller_token_hash !== null && row.controller_revoked_at === null;
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableId: row.table_id,
    joinCode: row.join_code.trim(),
    status: row.status,
    primaryDinerId: row.primary_diner_id,
    hasController,
    controlClaimExpiresAt: row.control_claim_expires_at
      ? new Date(row.control_claim_expires_at).toISOString()
      : null,
    joinLockedAt: row.join_locked_at ? new Date(row.join_locked_at).toISOString() : null,
    joinAlertAcknowledgedAt: row.join_alert_acknowledged_at
      ? new Date(row.join_alert_acknowledged_at).toISOString()
      : null,
    joinAlertAcknowledgedBy: row.join_alert_acknowledged_by,
    joinAlertAcknowledgedByName: row.join_alert_acknowledged_by_name ?? null,
    allergyHold: Boolean(row.allergy_hold),
    allergyHoldSetAt: row.allergy_hold_set_at
      ? new Date(row.allergy_hold_set_at).toISOString()
      : null,
    allergyHoldClearedAt: row.allergy_hold_cleared_at
      ? new Date(row.allergy_hold_cleared_at).toISOString()
      : null,
    openedAt: new Date(row.opened_at).toISOString(),
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
  };
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

export class TableSessionsService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly phoneHmacSecret: string,
    private readonly events: TableSessionEventListener = {}
  ) {}

  private async getActiveSessionForTable(
    client: QueryableClient,
    tableId: string
  ): Promise<TableSessionRow | null> {
    const res = await client.query<TableSessionRow>(
      `SELECT ts.id, ts.restaurant_id, ts.table_id, ts.join_code, ts.status,
              ts.primary_diner_id, ts.controller_token_hash, ts.controller_revoked_at,
              ts.control_claim_expires_at, ts.join_locked_at,
              ts.join_alert_acknowledged_at, ts.join_alert_acknowledged_by,
              ack.display_name AS join_alert_acknowledged_by_name,
              ts.opened_at, ts.closed_at
       FROM table_sessions ts
       LEFT JOIN staff_memberships ack
         ON ack.restaurant_id = ts.restaurant_id AND ack.id = ts.join_alert_acknowledged_by
       WHERE ts.table_id = $1 AND ts.status = 'active'
       FOR UPDATE OF ts`,
      [tableId]
    );
    return res.rows[0] ?? null;
  }

  private async generateUniqueActiveCode(
    client: QueryableClient,
    excludeCode?: string
  ): Promise<string> {
    for (let attempt = 0; attempt < MAX_CODE_GENERATION_ATTEMPTS; attempt++) {
      const candidate = generateFourDigitCode();
      if (excludeCode && candidate === excludeCode.trim()) continue;
      const conflict = await client.query<{ id: string }>(
        `SELECT id FROM table_sessions WHERE status = 'active' AND join_code = $1 LIMIT 1`,
        [candidate]
      );
      if (!conflict.rows[0]) {
        return candidate;
      }
    }
    throw new TableSessionError(
      "CODE_EXHAUSTED",
      "Unable to allocate a unique 4-digit table code after multiple attempts.",
      503
    );
  }

  async listTablesWithSessions(
    restaurantId: string,
    staffId: string,
    role: StaffRole
  ): Promise<WaiterTableSummaryDto[]> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const tableRes = await client.query<TableRow>(
        `SELECT t.id, t.restaurant_id, t.outlet_id, t.table_number, t.qr_token, t.status,
                t.assigned_waiter_id, s.display_name AS assigned_waiter_name,
                t.is_active, t.deactivated_at, t.created_at, t.updated_at
         FROM tables t
         LEFT JOIN staff_memberships s
           ON s.restaurant_id = t.restaurant_id AND s.id = t.assigned_waiter_id
         WHERE t.is_active = true
           AND ($1 = 'admin' OR t.assigned_waiter_id = $2)
         ORDER BY t.table_number ASC`,
        [role, staffId]
      );

      const sessionRes = await client.query<TableSessionRow>(
        `SELECT ts.id, ts.restaurant_id, ts.table_id, ts.join_code, ts.status,
                ts.primary_diner_id, ts.controller_token_hash, ts.controller_revoked_at,
                ts.control_claim_expires_at, ts.join_locked_at,
                ts.join_alert_acknowledged_at, ts.join_alert_acknowledged_by,
                ack.display_name AS join_alert_acknowledged_by_name,
                ts.allergy_hold, ts.allergy_hold_set_at, ts.allergy_hold_cleared_at,
                ts.opened_at, ts.closed_at
         FROM table_sessions ts
         LEFT JOIN staff_memberships ack
           ON ack.restaurant_id = ts.restaurant_id AND ack.id = ts.join_alert_acknowledged_by
         WHERE ts.status = 'active'`
      );

      const sessionByTable = new Map(sessionRes.rows.map((s) => [s.table_id, mapSessionRow(s)]));
      return tableRes.rows.map((t) => ({
        table: mapTableRow(t),
        activeSession: sessionByTable.get(t.id) ?? null,
      }));
    });
  }

  async openTableSession(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<{ table: TableDto; session: TableSessionDto }> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const tableRes = await client.query<TableRow>(
        `SELECT id, restaurant_id, outlet_id, table_number, qr_token, status,
                assigned_waiter_id, NULL::text AS assigned_waiter_name,
                is_active, deactivated_at, created_at, updated_at
         FROM tables
         WHERE id = $1
         FOR UPDATE`,
        [tableId]
      );
      const table = tableRes.rows[0];
      if (!table || !table.is_active) {
        throw new TableSessionError("TABLE_NOT_FOUND", "Active table not found.", 404);
      }
      if (table.status !== "Empty") {
        throw new TableSessionError(
          "TABLE_NOT_EMPTY",
          `Table ${table.table_number} is currently ${table.status} and cannot start a new session.`,
          409
        );
      }

      const existingSession = await this.getActiveSessionForTable(client, tableId);
      if (existingSession) {
        throw new TableSessionError(
          "SESSION_ALREADY_OPEN",
          "An active session is already open for this table.",
          409
        );
      }

      let createdSession: TableSessionRow | null = null;
      for (let attempt = 0; attempt < MAX_CODE_GENERATION_ATTEMPTS; attempt++) {
        const joinCode = await this.generateUniqueActiveCode(client);
        try {
          const ins = await client.query<TableSessionRow>(
            `INSERT INTO table_sessions (restaurant_id, table_id, join_code, status)
             VALUES ($1, $2, $3, 'active')
             RETURNING id, restaurant_id, table_id, join_code, status,
                       primary_diner_id, controller_token_hash, controller_revoked_at,
                       control_claim_expires_at, join_locked_at,
                       join_alert_acknowledged_at, join_alert_acknowledged_by,
                       opened_at, closed_at`,
            [restaurantId, tableId, joinCode]
          );
          createdSession = ins.rows[0];
          break;
        } catch (err) {
          if (isPgUniqueViolation(err)) continue;
          throw err;
        }
      }

      if (!createdSession) {
        throw new TableSessionError(
          "SESSION_CONFLICT",
          "Could not open table session due to concurrent conflict.",
          409
        );
      }

      const updatedTable = await client.query<TableRow>(
        `UPDATE tables
         SET status = 'Occupied', updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [tableId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table_session.opened', 'table_session', $3)`,
        [restaurantId, actorStaffId, createdSession.id]
      );

      return {
        table: mapTableRow(updatedTable.rows[0]),
        session: mapSessionRow(createdSession),
      };
    });
  }

  async replaceJoinCode(
    restaurantId: string,
    actorStaffId: string,
    tableId: string,
    input: ReplaceJoinCodeRequest
  ): Promise<TableSessionDto> {
    const reason = input.reason.trim();
    if (!reason || reason.length > 250) {
      throw new TableSessionError(
        "REASON_REQUIRED",
        "A reason (1–250 characters) is required for emergency code replacement.",
        400
      );
    }
    const revokeCurrent = Boolean(input.disconnectAllGuests);

    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const session = await this.getActiveSessionForTable(client, tableId);
      if (!session) {
        throw new TableSessionError("NO_ACTIVE_SESSION", "No active session on this table.", 404);
      }

      const newCode = await this.generateUniqueActiveCode(client, session.join_code);
      const claimExpires = revokeCurrent
        ? new Date(Date.now() + CONTROL_CLAIM_WINDOW_MINUTES * 60 * 1000)
        : session.control_claim_expires_at;

      const res = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET join_code = $2,
             join_locked_at = NULL,
             join_alert_acknowledged_at = NULL,
             join_alert_acknowledged_by = NULL,
             controller_token_hash = CASE WHEN $3 THEN NULL ELSE controller_token_hash END,
             controller_revoked_at = CASE WHEN $3 THEN now() ELSE controller_revoked_at END,
             control_claim_expires_at = $4
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   opened_at, closed_at`,
        [session.id, newCode, revokeCurrent, claimExpires]
      );

      if (revokeCurrent) {
        await client.query(
          `UPDATE cart_proposals
           SET expires_at = now()
           WHERE table_session_id = $1 AND applied_at IS NULL AND expires_at > now()`,
          [session.id]
        );
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'table_session.code_replaced', 'table_session', $3, $4)`,
        [
          restaurantId,
          actorStaffId,
          session.id,
          revokeCurrent ? `${reason} (controller revoked; 10-min claim window opened)` : reason,
        ]
      );

      return mapSessionRow(res.rows[0]);
    });

    if (revokeCurrent && this.events.onGuestsDisconnected) {
      await this.events.onGuestsDisconnected({
        restaurantId,
        tableSessionId: updated.id,
        tableId,
      });
    }
    if (this.events.onCodeReplaced) {
      await this.events.onCodeReplaced({
        restaurantId,
        tableSessionId: updated.id,
        tableId,
        disconnectAllGuests: revokeCurrent,
      });
    }

    return updated;
  }

  /**
   * Revokes the current controller and opens a 10-minute claim window so another
   * guest at the table can scan the QR, enter the 4-digit code + phone, and claim control.
   * Blocked if an online payment attempt is pending on the session's bill.
   */
  async transferController(
    restaurantId: string,
    actorStaffId: string,
    tableId: string,
    reason = "Waiter opened controller transfer"
  ): Promise<{ session: TableSessionDto; warnLoyaltyChanges: boolean }> {
    const result = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const session = await this.getActiveSessionForTable(client, tableId);
      if (!session) {
        throw new TableSessionError("NO_ACTIVE_SESSION", "No active session on this table.", 404);
      }

      const pendingPayment = await client.query<{ id: string }>(
        `SELECT pa.id
         FROM payment_attempts pa
         JOIN bills b ON b.restaurant_id = pa.restaurant_id AND b.id = pa.bill_id
         WHERE b.table_session_id = $1
           AND pa.status = 'pending'
           AND pa.method IN ('upi', 'card')
         LIMIT 1`,
        [session.id]
      );
      if (pendingPayment.rows[0]) {
        throw new TableSessionError(
          "PAYMENT_PENDING",
          "Cannot transfer control while an online payment is pending.",
          409
        );
      }

      const orderCheck = await client.query<{ id: string }>(
        `SELECT id FROM orders WHERE table_session_id = $1 LIMIT 1`,
        [session.id]
      );
      const warnLoyaltyChanges = !orderCheck.rows[0];

      const claimExpires = new Date(Date.now() + CONTROL_CLAIM_WINDOW_MINUTES * 60 * 1000);
      const res = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET controller_token_hash = NULL,
             controller_revoked_at = now(),
             control_claim_expires_at = $2
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   opened_at, closed_at`,
        [session.id, claimExpires]
      );

      // Expire any open AI/cart proposals owned by the old controller.
      await client.query(
        `UPDATE cart_proposals
         SET expires_at = now()
         WHERE table_session_id = $1 AND applied_at IS NULL AND expires_at > now()`,
        [session.id]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'table_session.control_transfer_opened', 'table_session', $3, $4)`,
        [restaurantId, actorStaffId, session.id, reason.trim() || "Controller transfer opened"]
      );

      return {
        session: mapSessionRow(res.rows[0]),
        warnLoyaltyChanges,
      };
    });

    if (this.events.onGuestsDisconnected) {
      await this.events.onGuestsDisconnected({
        restaurantId,
        tableSessionId: result.session.id,
        tableId,
      });
    }

    return result;
  }

  async revokeController(
    restaurantId: string,
    actorStaffId: string,
    tableId: string,
    reason = "Waiter revoked controller access"
  ): Promise<TableSessionDto> {
    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const session = await this.getActiveSessionForTable(client, tableId);
      if (!session) {
        throw new TableSessionError("NO_ACTIVE_SESSION", "No active session on this table.", 404);
      }

      const res = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET controller_token_hash = NULL,
             controller_revoked_at = now(),
             control_claim_expires_at = NULL
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   opened_at, closed_at`,
        [session.id]
      );

      await client.query(
        `UPDATE cart_proposals
         SET expires_at = now()
         WHERE table_session_id = $1 AND applied_at IS NULL AND expires_at > now()`,
        [session.id]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'table_session.controller_revoked', 'table_session', $3, $4)`,
        [restaurantId, actorStaffId, session.id, reason.trim() || "Revoked by staff"]
      );

      return mapSessionRow(res.rows[0]);
    });

    if (this.events.onGuestsDisconnected) {
      await this.events.onGuestsDisconnected({
        restaurantId,
        tableSessionId: updated.id,
        tableId,
      });
    }

    return updated;
  }

  async moveTable(
    restaurantId: string,
    actorStaffId: string,
    sourceTableId: string,
    destinationTableId: string
  ): Promise<{
    sourceTable: TableDto;
    destinationTable: TableDto;
    session: TableSessionDto;
  }> {
    if (!destinationTableId || sourceTableId === destinationTableId) {
      throw new TableSessionError(
        "INVALID_DESTINATION",
        "Destination table must be different from source table.",
        400
      );
    }

    const moveResult = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const orderedIds = [sourceTableId, destinationTableId].sort();
      const lockedTables = await client.query<TableRow>(
        `SELECT id, restaurant_id, outlet_id, table_number, qr_token, status,
                assigned_waiter_id, NULL::text AS assigned_waiter_name,
                is_active, deactivated_at, created_at, updated_at
         FROM tables
         WHERE id = ANY($1::uuid[])
         ORDER BY id ASC
         FOR UPDATE`,
        [orderedIds]
      );

      const src = lockedTables.rows.find((t) => t.id === sourceTableId);
      const dst = lockedTables.rows.find((t) => t.id === destinationTableId);

      if (!src || !src.is_active) {
        throw new TableSessionError("SOURCE_NOT_FOUND", "Source table not found.", 404);
      }
      if (!dst || !dst.is_active) {
        throw new TableSessionError("DESTINATION_NOT_FOUND", "Destination table not found.", 404);
      }
      if (dst.status !== "Empty") {
        throw new TableSessionError(
          "DESTINATION_NOT_EMPTY",
          `Destination table ${dst.table_number} is currently ${dst.status}.`,
          409
        );
      }

      const session = await this.getActiveSessionForTable(client, sourceTableId);
      if (!session) {
        throw new TableSessionError(
          "NO_ACTIVE_SESSION",
          "Source table does not have an active session to move.",
          404
        );
      }

      const movedSessionRes = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET table_id = $2
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   opened_at, closed_at`,
        [session.id, destinationTableId]
      );

      const updatedSrcRes = await client.query<TableRow>(
        `UPDATE tables
         SET status = 'Needs cleaning', updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [sourceTableId]
      );

      const updatedDstRes = await client.query<TableRow>(
        `UPDATE tables
         SET status = 'Occupied', updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [destinationTableId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'table.moved', 'table_session', $3, $4)`,
        [
          restaurantId,
          actorStaffId,
          session.id,
          `Moved from ${src.table_number} to ${dst.table_number}`,
        ]
      );

      return {
        sourceTable: mapTableRow(updatedSrcRes.rows[0]),
        destinationTable: mapTableRow(updatedDstRes.rows[0]),
        session: mapSessionRow(movedSessionRes.rows[0]),
      };
    });

    if (this.events.onTableMoved) {
      await this.events.onTableMoved({
        restaurantId,
        tableSessionId: moveResult.session.id,
        fromTableId: sourceTableId,
        toTableId: destinationTableId,
        toTableNumber: moveResult.destinationTable.tableNumber,
        newWaiterId: moveResult.destinationTable.assignedWaiterId,
      });
    }

    return moveResult;
  }

  async markTableClean(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<TableDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const tableRes = await client.query<TableRow>(
        `SELECT id, restaurant_id, outlet_id, table_number, qr_token, status,
                assigned_waiter_id, NULL::text AS assigned_waiter_name,
                is_active, deactivated_at, created_at, updated_at
         FROM tables WHERE id = $1 FOR UPDATE`,
        [tableId]
      );
      const table = tableRes.rows[0];
      if (!table || !table.is_active) {
        throw new TableSessionError("TABLE_NOT_FOUND", "Active table not found.", 404);
      }
      if (table.status !== "Needs cleaning") {
        throw new TableSessionError(
          "INVALID_TABLE_STATE",
          `Table ${table.table_number} is ${table.status}, not Needs cleaning.`,
          409
        );
      }

      const updated = await client.query<TableRow>(
        `UPDATE tables
         SET status = 'Empty', updated_at = now()
         WHERE id = $1
         RETURNING id, restaurant_id, outlet_id, table_number, qr_token, status,
                   assigned_waiter_id, NULL::text AS assigned_waiter_name,
                   is_active, deactivated_at, created_at, updated_at`,
        [tableId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table.marked_clean', 'table', $3)`,
        [restaurantId, actorStaffId, tableId]
      );

      return mapTableRow(updated.rows[0]);
    });
  }

  async acknowledgeJoinAlert(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<TableSessionDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const session = await this.getActiveSessionForTable(client, tableId);
      if (!session) {
        throw new TableSessionError("NO_ACTIVE_SESSION", "No active session on this table.", 404);
      }

      const res = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET join_alert_acknowledged_at = now(),
             join_alert_acknowledged_by = $2
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   opened_at, closed_at`,
        [session.id, actorStaffId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table_session.alert_acknowledged', 'table_session', $3)`,
        [restaurantId, actorStaffId, session.id]
      );

      return mapSessionRow(res.rows[0]);
    });
  }

  async changePrimaryDiner(
    restaurantId: string,
    actorStaffId: string,
    tableId: string,
    input: ChangePrimaryDinerRequest
  ): Promise<TableSessionDto> {
    let normalized: { e164: string; last4: string };
    try {
      normalized = normalizePhoneNumber(input.phone);
    } catch (err) {
      if (err instanceof GuestCryptoError) {
        throw new TableSessionError(err.code, err.message, err.statusCode);
      }
      throw err;
    }

    const phoneHash = hashPhoneForRestaurant(
      normalized.e164,
      restaurantId,
      this.phoneHmacSecret
    );

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const session = await this.getActiveSessionForTable(client, tableId);
      if (!session) {
        throw new TableSessionError("NO_ACTIVE_SESSION", "No active session on this table.", 404);
      }

      const dinerRes = await client.query<{ id: string }>(
        `INSERT INTO primary_diners (restaurant_id, phone_hash, phone_last4)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id, phone_hash)
         DO UPDATE SET phone_last4 = EXCLUDED.phone_last4
         RETURNING id`,
        [restaurantId, phoneHash, normalized.last4]
      );
      const primaryDinerId = dinerRes.rows[0].id;

      const updated = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET primary_diner_id = $2
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   opened_at, closed_at`,
        [session.id, primaryDinerId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'table_session.primary_diner_changed', 'table_session', $3, $4)`,
        [
          restaurantId,
          actorStaffId,
          session.id,
          input.reason?.trim() || `Changed to ****${normalized.last4}`,
        ]
      );

      return mapSessionRow(updated.rows[0]);
    });
  }

  async clearAllergyHold(
    restaurantId: string,
    actorStaffId: string,
    tableId: string
  ): Promise<TableSessionDto> {
    const cleared = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const sessionRes = await client.query<{ id: string }>(
        `SELECT id FROM table_sessions
         WHERE table_id = $1 AND status = 'active'
         FOR UPDATE`,
        [tableId]
      );
      const session = sessionRes.rows[0];
      if (!session) {
        throw new TableSessionError(
          "SESSION_NOT_FOUND",
          "No active session found for this table.",
          404
        );
      }

      const updated = await client.query<TableSessionRow>(
        `UPDATE table_sessions
         SET allergy_hold = false,
             allergy_hold_cleared_at = now(),
             allergy_hold_cleared_by = $2
         WHERE id = $1
         RETURNING id, restaurant_id, table_id, join_code, status,
                   primary_diner_id, controller_token_hash, controller_revoked_at,
                   control_claim_expires_at, join_locked_at,
                   join_alert_acknowledged_at, join_alert_acknowledged_by,
                   allergy_hold, allergy_hold_set_at, allergy_hold_cleared_at,
                   opened_at, closed_at`,
        [session.id, actorStaffId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'table_session.allergy_hold_cleared', 'table_session', $3)`,
        [restaurantId, actorStaffId, session.id]
      );

      return mapSessionRow(updated.rows[0]);
    });

    if (this.events.onTableAllergyHoldChanged) {
      await this.events.onTableAllergyHoldChanged({
        restaurantId,
        tableSessionId: cleared.id,
        tableId,
        allergyHold: false,
      });
    }

    return cleared;
  }
}
