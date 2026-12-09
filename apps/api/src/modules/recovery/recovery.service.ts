import type { Pool } from "pg";
import type {
  OrderStatus,
  RecoveryOrderCheckDto,
  RecoveryOrderState,
  RecoveryStatusDto,
  RecoveryTableCheckDto,
  TableStatus,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";

export class RecoveryServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "RecoveryServiceError";
  }
}

export interface RecoveryEventListener {
  onRecoveryChanged?: (event: {
    restaurantId: string;
    isActive: boolean;
  }) => void | Promise<void>;
}

const VALID_RECOVERY_STATES = new Set<RecoveryOrderState>([
  "needs_check",
  "not_started",
  "preparing",
  "ready",
  "served",
  "unclear",
]);

export class RecoveryService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly events: RecoveryEventListener = {}
  ) {}

  async isRecoveryActive(restaurantId: string): Promise<boolean> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<{ is_active: boolean }>(
        `SELECT is_active FROM recovery_states LIMIT 1`
      );
      return Boolean(res.rows[0]?.is_active);
    });
  }

  private async buildStatus(
    client: QueryableClient
  ): Promise<RecoveryStatusDto> {
    const [stateRes, orderRes, tableRes] = await Promise.all([
      client.query<{
        is_active: boolean;
        started_at: Date | null;
        started_by: string | null;
        ended_at: Date | null;
        ended_by: string | null;
        notes: string | null;
      }>(
        `SELECT is_active, started_at, started_by, ended_at, ended_by, notes
         FROM recovery_states
         LIMIT 1`
      ),
      client.query<{
        order_id: string;
        table_number: string;
        order_status: OrderStatus;
        recorded_state: RecoveryOrderState;
        fresh_allergy_checked: boolean;
        checked_at: Date | null;
      }>(
        `SELECT roc.order_id, t.table_number, o.status AS order_status,
                roc.recorded_state, roc.fresh_allergy_checked, roc.checked_at
         FROM recovery_order_checks roc
         JOIN orders o ON o.restaurant_id = roc.restaurant_id AND o.id = roc.order_id
         JOIN table_sessions ts ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         ORDER BY o.created_at ASC`
      ),
      client.query<{
        table_id: string;
        table_number: string;
        table_status: TableStatus;
        payments_reconciled: boolean;
        codes_reconciled: boolean;
        checked_at: Date | null;
      }>(
        `SELECT rtc.table_id, t.table_number, t.status AS table_status,
                rtc.payments_reconciled, rtc.codes_reconciled, rtc.checked_at
         FROM recovery_table_checks rtc
         JOIN tables t ON t.restaurant_id = rtc.restaurant_id AND t.id = rtc.table_id
         ORDER BY t.table_number ASC`
      ),
    ]);

    const state = stateRes.rows[0];
    const orderChecks: RecoveryOrderCheckDto[] = orderRes.rows.map((r) => ({
      orderId: r.order_id,
      tableNumber: r.table_number,
      orderStatus: r.order_status,
      recordedState: r.recorded_state,
      freshAllergyChecked: r.fresh_allergy_checked,
      checkedAt: r.checked_at ? new Date(r.checked_at).toISOString() : null,
    }));
    const tableChecks: RecoveryTableCheckDto[] = tableRes.rows.map((r) => ({
      tableId: r.table_id,
      tableNumber: r.table_number,
      tableStatus: r.table_status,
      paymentsReconciled: r.payments_reconciled,
      codesReconciled: r.codes_reconciled,
      checkedAt: r.checked_at ? new Date(r.checked_at).toISOString() : null,
    }));

    return {
      isActive: Boolean(state?.is_active),
      startedAt: state?.started_at ? new Date(state.started_at).toISOString() : null,
      startedBy: state?.started_by ?? null,
      endedAt: state?.ended_at ? new Date(state.ended_at).toISOString() : null,
      endedBy: state?.ended_by ?? null,
      notes: state?.notes ?? null,
      orderChecks,
      tableChecks,
    };
  }

  async getStatus(restaurantId: string): Promise<RecoveryStatusDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      return this.buildStatus(client);
    });
  }

  async startRecovery(
    restaurantId: string,
    adminStaffId: string,
    notes?: string
  ): Promise<RecoveryStatusDto> {
    const status = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      await client.query(
        `INSERT INTO recovery_states (restaurant_id, is_active, started_by, started_at, ended_by, ended_at, notes, updated_at)
         VALUES ($1, true, $2, now(), NULL, NULL, $3, now())
         ON CONFLICT (restaurant_id)
         DO UPDATE SET
           is_active = true,
           started_by = EXCLUDED.started_by,
           started_at = now(),
           ended_by = NULL,
           ended_at = NULL,
           notes = EXCLUDED.notes,
           updated_at = now()`,
        [restaurantId, adminStaffId, notes?.trim() || null]
      );

      // Mark all non-terminal orders as needs_check
      await client.query(
        `INSERT INTO recovery_order_checks (restaurant_id, order_id, recorded_state, fresh_allergy_checked)
         SELECT $1, o.id, 'needs_check', false
         FROM orders o
         WHERE o.status NOT IN ('Served', 'Cancelled')
         ON CONFLICT (restaurant_id, order_id)
         DO UPDATE SET recorded_state = 'needs_check', fresh_allergy_checked = false, checked_at = NULL, updated_at = now()`,
        [restaurantId]
      );

      // Seed table checks for all active tables
      await client.query(
        `INSERT INTO recovery_table_checks (restaurant_id, table_id, payments_reconciled, codes_reconciled)
         SELECT $1, t.id, false, false
         FROM tables t
         WHERE t.is_active = true
         ON CONFLICT (restaurant_id, table_id)
         DO UPDATE SET payments_reconciled = false, codes_reconciled = false, checked_at = NULL, updated_at = now()`,
        [restaurantId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'recovery.started', 'recovery_state', NULL, $3)`,
        [restaurantId, adminStaffId, notes?.trim() || "Entered recovery mode"]
      );

      return this.buildStatus(client);
    });

    if (this.events.onRecoveryChanged) {
      await this.events.onRecoveryChanged({ restaurantId, isActive: true });
    }
    return status;
  }

  async checkOrder(params: {
    restaurantId: string;
    staffId: string;
    orderId: string;
    recordedState: RecoveryOrderState;
    freshAllergyChecked: boolean;
  }): Promise<RecoveryStatusDto> {
    if (!VALID_RECOVERY_STATES.has(params.recordedState) || params.recordedState === "needs_check") {
      throw new RecoveryServiceError(
        "INVALID_RECOVERY_STATE",
        "State must be one of: not_started, preparing, ready, served, unclear.",
        400
      );
    }

    if (params.recordedState === "not_started" && !params.freshAllergyChecked) {
      throw new RecoveryServiceError(
        "ALLERGY_RECHECK_REQUIRED",
        "A fresh allergy check is required before confirming a not-started order.",
        409
      );
    }

    return withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const upd = await client.query<{ order_id: string }>(
        `UPDATE recovery_order_checks
         SET recorded_state = $2,
             fresh_allergy_checked = $3,
             checked_by = $4,
             checked_at = now(),
             updated_at = now()
         WHERE order_id = $1
         RETURNING order_id`,
        [params.orderId, params.recordedState, params.freshAllergyChecked, params.staffId]
      );
      if (!upd.rows[0]) {
        throw new RecoveryServiceError("ORDER_CHECK_NOT_FOUND", "Recovery order check not found.", 404);
      }

      // Never resend preparing/ready/served to kitchen; only update order status if served
      if (params.recordedState === "served") {
        await client.query(
          `UPDATE orders SET status = 'Served', updated_at = now() WHERE id = $1`,
          [params.orderId]
        );
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'recovery.order_checked', 'order', $3, $4)`,
        [params.restaurantId, params.staffId, params.orderId, params.recordedState]
      );

      return this.buildStatus(client);
    });
  }

  async checkTable(params: {
    restaurantId: string;
    staffId: string;
    tableId: string;
    paymentsReconciled: boolean;
    codesReconciled: boolean;
  }): Promise<RecoveryStatusDto> {
    return withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const upd = await client.query<{ table_id: string }>(
        `UPDATE recovery_table_checks
         SET payments_reconciled = $2,
             codes_reconciled = $3,
             checked_by = $4,
             checked_at = now(),
             updated_at = now()
         WHERE table_id = $1
         RETURNING table_id`,
        [params.tableId, params.paymentsReconciled, params.codesReconciled, params.staffId]
      );
      if (!upd.rows[0]) {
        throw new RecoveryServiceError("TABLE_CHECK_NOT_FOUND", "Recovery table check not found.", 404);
      }

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'recovery.table_checked', 'table', $3)`,
        [params.restaurantId, params.staffId, params.tableId]
      );

      return this.buildStatus(client);
    });
  }

  async endRecovery(restaurantId: string, adminStaffId: string): Promise<RecoveryStatusDto> {
    const status = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const pendingOrdersRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM recovery_order_checks
         WHERE recorded_state IN ('needs_check', 'unclear')`
      );
      if ((pendingOrdersRes.rows[0]?.cnt ?? 0) > 0) {
        throw new RecoveryServiceError(
          "ORDERS_NOT_RECONCILED",
          "All open orders must be checked and resolved (none left as needs_check or unclear) before ending Recovery mode.",
          409
        );
      }

      const pendingTablesRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM recovery_table_checks
         WHERE payments_reconciled = false OR codes_reconciled = false`
      );
      if ((pendingTablesRes.rows[0]?.cnt ?? 0) > 0) {
        throw new RecoveryServiceError(
          "TABLES_NOT_RECONCILED",
          "Every active table must have payments and table codes reconciled before ending Recovery mode.",
          409
        );
      }

      await client.query(
        `UPDATE recovery_states
         SET is_active = false,
             ended_by = $2,
             ended_at = now(),
             updated_at = now()
         WHERE restaurant_id = $1`,
        [restaurantId, adminStaffId]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'recovery.ended', 'recovery_state', NULL, 'All tables and orders reconciled')`,
        [restaurantId, adminStaffId]
      );

      return this.buildStatus(client);
    });

    if (this.events.onRecoveryChanged) {
      await this.events.onRecoveryChanged({ restaurantId, isActive: false });
    }
    return status;
  }
}
