import type { Pool } from "pg";
import type {
  AddOrderItemRequest,
  OrderDto,
  OrderItemDto,
  OrderStatus,
  StaffRole,
  UpdateOrderItemRequest,
  WaiterOrderDto,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import { computeTaxPaise } from "../carts/carts.service.js";
import { MenuService } from "../menu/menu.service.js";

export class OrderServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

export interface OrderEventListener {
  onOrderAccepted?: (event: {
    restaurantId: string;
    tableSessionId: string;
    orderId: string;
  }) => void | Promise<void>;
  onOrderUpdated?: (event: {
    restaurantId: string;
    tableSessionId: string;
    orderId: string;
  }) => void | Promise<void>;
  onOrderCancelled?: (event: {
    restaurantId: string;
    tableSessionId: string;
    orderId: string;
  }) => void | Promise<void>;
  onOrderServed?: (event: {
    restaurantId: string;
    tableSessionId: string;
    orderId: string;
  }) => void | Promise<void>;
}

interface OrderJoinedRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  cart_id: string | null;
  cart_version: number | null;
  status: OrderStatus;
  allergy_hold: boolean;
  allergy_checked_by: string | null;
  allergy_checked_at: Date | null;
  cancel_reason: string | null;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  expected_ready_at?: Date | null;
  created_at: Date;
  table_id: string;
  table_number: string;
  assigned_waiter_id: string | null;
  session_allergy_hold?: boolean;
  allergy_details: string | null;
}

interface OrderItemRow {
  id: string;
  menu_item_id: string;
  item_name_snapshot: string;
  unit_price_paise: number;
  quantity: number;
  notes: string | null;
  gst_rate_bps: number;
}

const PRE_PREP_EDITABLE_STATUSES = new Set<OrderStatus>([
  "Sent",
  "Allergy check pending",
  "Accepted",
]);

export class OrdersService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly menuService: MenuService,
    private readonly events: OrderEventListener = {},
    private readonly isRecoveryActive?: (restaurantId: string) => Promise<boolean>
  ) {}

  private async lockOrderForUpdate(
    client: QueryableClient,
    orderId: string
  ): Promise<OrderJoinedRow> {
    const res = await client.query<OrderJoinedRow>(
      `SELECT o.id, o.restaurant_id, o.table_session_id, o.cart_id, o.cart_version,
              o.status, o.allergy_hold, o.allergy_checked_by, o.allergy_checked_at,
              o.cancel_reason, o.subtotal_paise, o.tax_paise, o.total_paise, o.created_at,
              ts.table_id, t.table_number, t.assigned_waiter_id,
              ts.allergy_hold AS session_allergy_hold,
              ad.details_text AS allergy_details
       FROM orders o
       JOIN table_sessions ts ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
       JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
       LEFT JOIN allergy_declarations ad
         ON ad.restaurant_id = o.restaurant_id AND ad.order_id = o.id
       WHERE o.id = $1
       FOR UPDATE OF o`,
      [orderId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new OrderServiceError("ORDER_NOT_FOUND", "Order not found.", 404);
    }
    return row;
  }

  private async loadOrderItems(
    client: QueryableClient,
    orderId: string
  ): Promise<OrderItemRow[]> {
    const res = await client.query<OrderItemRow>(
      `SELECT id, menu_item_id, item_name_snapshot, unit_price_paise, quantity, notes, gst_rate_bps
       FROM order_items
       WHERE order_id = $1
       ORDER BY id ASC`,
      [orderId]
    );
    return res.rows;
  }

  private async loadOrderItemsByOrderIds(
    client: QueryableClient,
    restaurantId: string,
    orderIds: string[]
  ): Promise<Map<string, OrderItemRow[]>> {
    const map = new Map<string, OrderItemRow[]>();
    if (orderIds.length === 0) return map;

    const res = await client.query<OrderItemRow & { order_id: string }>(
      `SELECT id, order_id, menu_item_id, item_name_snapshot, unit_price_paise, quantity, notes, gst_rate_bps
       FROM order_items
       WHERE restaurant_id = $1 AND order_id = ANY($2::uuid[])
       ORDER BY id ASC`,
      [restaurantId, orderIds]
    );
    for (const row of res.rows) {
      const list = map.get(row.order_id) ?? [];
      list.push(row);
      map.set(row.order_id, list);
    }
    return map;
  }

  private async recalculateOrderTotals(
    client: QueryableClient,
    orderId: string
  ): Promise<{ subtotalPaise: number; taxPaise: number; totalPaise: number }> {
    const items = await this.loadOrderItems(client, orderId);
    const outletRes = await client.query<{ gst_rate_bps: number }>(
      `SELECT gst_rate_bps FROM outlets ORDER BY created_at ASC LIMIT 1`
    );
    const gstRateBps = Number(outletRes.rows[0]?.gst_rate_bps ?? 500);
    const subtotalPaise = items.reduce(
      (sum, i) => sum + i.unit_price_paise * i.quantity,
      0
    );
    const taxPaise = computeTaxPaise(subtotalPaise, gstRateBps);
    const totalPaise = subtotalPaise + taxPaise;

    await client.query(
      `UPDATE orders
       SET subtotal_paise = $2, tax_paise = $3, total_paise = $4, updated_at = now()
       WHERE id = $1`,
      [orderId, subtotalPaise, taxPaise, totalPaise]
    );

    return { subtotalPaise, taxPaise, totalPaise };
  }

  private mapWaiterOrder(row: OrderJoinedRow, items: OrderItemRow[]): WaiterOrderDto {
    return {
      id: row.id,
      restaurantId: row.restaurant_id,
      tableSessionId: row.table_session_id,
      cartId: row.cart_id,
      cartVersion: row.cart_version,
      status: row.status,
      allergyHold: row.allergy_hold,
      subtotalPaise: row.subtotal_paise,
      taxPaise: row.tax_paise,
      totalPaise: row.total_paise,
      items: items.map(
        (i): OrderItemDto => ({
          id: i.id,
          menuItemId: i.menu_item_id,
          itemNameSnapshot: i.item_name_snapshot,
          unitPricePaise: i.unit_price_paise,
          quantity: i.quantity,
          notes: i.notes,
          gstRateBps: i.gst_rate_bps,
        })
      ),
      expectedReadyAt: row.expected_ready_at
        ? new Date(row.expected_ready_at).toISOString()
        : null,
      createdAt: new Date(row.created_at).toISOString(),
      tableId: row.table_id,
      tableNumber: row.table_number,
      sessionAllergyHold: Boolean(row.session_allergy_hold),
      allergyDetails: row.allergy_details ?? null,
      allergyCheckedBy: row.allergy_checked_by,
      allergyCheckedAt: row.allergy_checked_at
        ? new Date(row.allergy_checked_at).toISOString()
        : null,
      cancelReason: row.cancel_reason,
    };
  }

  async listGuestOrders(
    restaurantId: string,
    tableSessionId: string
  ): Promise<OrderDto[]> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<OrderJoinedRow>(
        `SELECT o.id, o.restaurant_id, o.table_session_id, o.cart_id, o.cart_version,
                o.status, o.allergy_hold, o.allergy_checked_by, o.allergy_checked_at,
                NULL::text AS cancel_reason, o.subtotal_paise, o.tax_paise, o.total_paise,
                o.expected_ready_at, o.created_at,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                NULL::text AS allergy_details
         FROM orders o
         JOIN table_sessions ts ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         WHERE o.table_session_id = $1
         ORDER BY o.created_at DESC`,
        [tableSessionId]
      );
      const itemsByOrder = await this.loadOrderItemsByOrderIds(
        client,
        restaurantId,
        res.rows.map((r) => r.id)
      );
      return res.rows.map((row): OrderDto => {
        const dto = this.mapWaiterOrder(row, itemsByOrder.get(row.id) ?? []);
        return {
          id: dto.id,
          restaurantId: dto.restaurantId,
          tableSessionId: dto.tableSessionId,
          cartId: dto.cartId,
          cartVersion: dto.cartVersion,
          status: dto.status,
          allergyHold: dto.allergyHold,
          subtotalPaise: dto.subtotalPaise,
          taxPaise: dto.taxPaise,
          totalPaise: dto.totalPaise,
          items: dto.items,
          expectedReadyAt: dto.expectedReadyAt ?? null,
          createdAt: dto.createdAt,
        };
      });
    });
  }

  async listStaffOrders(
    restaurantId: string,
    staffId: string,
    role: StaffRole
  ): Promise<WaiterOrderDto[]> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<OrderJoinedRow>(
        `SELECT o.id, o.restaurant_id, o.table_session_id, o.cart_id, o.cart_version,
                o.status, o.allergy_hold, o.allergy_checked_by, o.allergy_checked_at,
                o.cancel_reason, o.subtotal_paise, o.tax_paise, o.total_paise, o.created_at,
                ts.table_id, t.table_number, t.assigned_waiter_id,
                ts.allergy_hold AS session_allergy_hold,
                ad.details_text AS allergy_details
         FROM orders o
         JOIN table_sessions ts ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         LEFT JOIN allergy_declarations ad
           ON ad.restaurant_id = o.restaurant_id AND ad.order_id = o.id
         WHERE ts.status = 'active'
           AND ($1 = 'admin' OR t.assigned_waiter_id = $2)
         ORDER BY o.created_at DESC`,
        [role, staffId]
      );
      const itemsByOrder = await this.loadOrderItemsByOrderIds(
        client,
        restaurantId,
        res.rows.map((r) => r.id)
      );
      return res.rows.map((row) =>
        this.mapWaiterOrder(row, itemsByOrder.get(row.id) ?? [])
      );
    });
  }

  /**
   * Waiter-only order acceptance (admin has NO acceptance backup).
   */
  async acceptOrder(
    restaurantId: string,
    waiterStaffId: string,
    orderId: string
  ): Promise<WaiterOrderDto> {
    if (this.isRecoveryActive && (await this.isRecoveryActive(restaurantId))) {
      throw new OrderServiceError(
        "RECOVERY_MODE_ACTIVE",
        "Automatic kitchen sends are paused during Recovery mode.",
        503
      );
    }
    const accepted = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      const sessRes = await client.query<{ allergy_hold: boolean }>(
        `SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE`,
        [row.table_session_id]
      );
      if (sessRes.rows[0]?.allergy_hold) {
        throw new OrderServiceError(
          "ALLERGY_HOLD_ACTIVE",
          "Clear the table allergy hold before accepting orders for this table.",
          409
        );
      }
      if (row.assigned_waiter_id !== waiterStaffId) {
        throw new OrderServiceError(
          "FORBIDDEN",
          "Only the waiter assigned to this table can accept orders.",
          403
        );
      }
      if (row.allergy_hold && !row.allergy_checked_at) {
        throw new OrderServiceError(
          "ALLERGY_CHECK_REQUIRED",
          "Record the customer and kitchen allergy check before accepting this order.",
          409
        );
      }
      if (row.status !== "Sent") {
        throw new OrderServiceError(
          "INVALID_ORDER_STATE",
          `Order is currently ${row.status} and cannot be accepted.`,
          409
        );
      }

      await client.query(
        `UPDATE orders SET status = 'Accepted', updated_at = now() WHERE id = $1`,
        [orderId]
      );
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'order.accepted', 'order', $3)`,
        [restaurantId, waiterStaffId, orderId]
      );

      row.status = "Accepted";
      const items = await this.loadOrderItems(client, orderId);
      return this.mapWaiterOrder(row, items);
    });

    if (this.events.onOrderAccepted) {
      await this.events.onOrderAccepted({
        restaurantId,
        tableSessionId: accepted.tableSessionId,
        orderId: accepted.id,
      });
    }
    return accepted;
  }

  /**
   * Records waiter's customer & kitchen allergy check and accepts the held order in one transaction.
   * Never copies allergy text into audit_events.
   */
  async recordAllergyCheckAndAccept(
    restaurantId: string,
    actorStaffId: string,
    orderId: string,
    actorRole: StaffRole = "waiter"
  ): Promise<WaiterOrderDto> {
    if (this.isRecoveryActive && (await this.isRecoveryActive(restaurantId))) {
      throw new OrderServiceError(
        "RECOVERY_MODE_ACTIVE",
        "Automatic kitchen sends are paused during Recovery mode.",
        503
      );
    }
    const accepted = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      const sessRes = await client.query<{ allergy_hold: boolean }>(
        `SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE`,
        [row.table_session_id]
      );
      if (actorRole !== "admin" && row.assigned_waiter_id !== actorStaffId) {
        throw new OrderServiceError(
          "FORBIDDEN",
          "Only the waiter assigned to this table or an admin can record the allergy check.",
          403
        );
      }
      if (row.status !== "Allergy check pending") {
        throw new OrderServiceError(
          "INVALID_ORDER_STATE",
          `Order is currently ${row.status}, not Allergy check pending.`,
          409
        );
      }

      await client.query(
        `UPDATE orders
         SET status = 'Accepted',
             allergy_checked_by = $2,
             allergy_checked_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [orderId, actorStaffId]
      );
      if (sessRes.rows[0]?.allergy_hold) {
        await client.query(
          `UPDATE table_sessions
           SET allergy_hold = false,
               allergy_hold_cleared_at = now(),
               allergy_hold_cleared_by = $2
           WHERE id = $1`,
          [row.table_session_id, actorStaffId]
        );
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
           VALUES ($1, 'staff', $2, 'table_session.allergy_hold_cleared', 'table_session', $3)`,
          [restaurantId, actorStaffId, row.table_session_id]
        );
      }
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'order.allergy_checked_and_accepted', 'order', $3)`,
        [restaurantId, actorStaffId, orderId]
      );

      row.status = "Accepted";
      row.allergy_checked_by = actorStaffId;
      row.allergy_checked_at = new Date();
      const items = await this.loadOrderItems(client, orderId);
      return this.mapWaiterOrder(row, items);
    });

    if (this.events.onOrderAccepted) {
      await this.events.onOrderAccepted({
        restaurantId,
        tableSessionId: accepted.tableSessionId,
        orderId: accepted.id,
      });
    }
    return accepted;
  }

  private assertCanEditOrder(
    row: OrderJoinedRow,
    actorStaffId: string,
    role: StaffRole
  ): void {
    if (role !== "admin" && row.assigned_waiter_id !== actorStaffId) {
      throw new OrderServiceError(
        "FORBIDDEN",
        "You are not assigned to this table.",
        403
      );
    }
    if (!PRE_PREP_EDITABLE_STATUSES.has(row.status)) {
      throw new OrderServiceError(
        "PREPARATION_STARTED",
        `Order is ${row.status}; items cannot be edited once preparation starts.`,
        409
      );
    }
  }

  async addOrderItem(
    restaurantId: string,
    actorStaffId: string,
    role: StaffRole,
    orderId: string,
    input: AddOrderItemRequest
  ): Promise<WaiterOrderDto> {
    const qty = Number(input.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw new OrderServiceError("INVALID_QUANTITY", "Quantity must be between 1 and 20.", 400);
    }

    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      this.assertCanEditOrder(row, actorStaffId, role);

      await this.menuService.assertItemsAvailable(client, restaurantId, [input.menuItemId]);

      const itemRes = await client.query<{ name_en: string; price_paise: number }>(
        `SELECT name_en, price_paise FROM menu_items WHERE id = $1`,
        [input.menuItemId]
      );
      const menu = itemRes.rows[0];
      const outletRes = await client.query<{ gst_rate_bps: number }>(
        `SELECT gst_rate_bps FROM outlets ORDER BY created_at ASC LIMIT 1`
      );
      const gstRateBps = Number(outletRes.rows[0]?.gst_rate_bps ?? 500);

      await client.query(
        `INSERT INTO order_items (
           restaurant_id, order_id, menu_item_id, item_name_snapshot,
           unit_price_paise, quantity, notes, gst_rate_bps
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          restaurantId,
          orderId,
          input.menuItemId,
          menu.name_en,
          menu.price_paise,
          qty,
          input.notes?.trim() || null,
          gstRateBps,
        ]
      );

      if (row.status === "Accepted") {
        await client.query(
          `UPDATE orders SET is_updated = true, updated_at = now() WHERE id = $1`,
          [orderId]
        );
      }

      const totals = await this.recalculateOrderTotals(client, orderId);
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'order.item_added', 'order', $3)`,
        [restaurantId, actorStaffId, orderId]
      );

      row.subtotal_paise = totals.subtotalPaise;
      row.tax_paise = totals.taxPaise;
      row.total_paise = totals.totalPaise;
      const items = await this.loadOrderItems(client, orderId);
      return this.mapWaiterOrder(row, items);
    });

    if (this.events.onOrderUpdated) {
      await this.events.onOrderUpdated({
        restaurantId,
        tableSessionId: updated.tableSessionId,
        orderId: updated.id,
      });
    }
    return updated;
  }

  async updateOrderItem(
    restaurantId: string,
    actorStaffId: string,
    role: StaffRole,
    orderId: string,
    orderItemId: string,
    input: UpdateOrderItemRequest
  ): Promise<WaiterOrderDto> {
    const qty = Number(input.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) {
      throw new OrderServiceError("INVALID_QUANTITY", "Quantity must be between 1 and 20.", 400);
    }

    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      this.assertCanEditOrder(row, actorStaffId, role);

      const upd = await client.query<{ id: string }>(
        `UPDATE order_items
         SET quantity = $2, notes = COALESCE($3, notes)
         WHERE id = $1 AND order_id = $4
         RETURNING id`,
        [orderItemId, qty, input.notes !== undefined ? input.notes.trim() || null : null, orderId]
      );
      if (!upd.rows[0]) {
        throw new OrderServiceError("ORDER_ITEM_NOT_FOUND", "Order item not found.", 404);
      }

      if (row.status === "Accepted") {
        await client.query(
          `UPDATE orders SET is_updated = true, updated_at = now() WHERE id = $1`,
          [orderId]
        );
      }

      const totals = await this.recalculateOrderTotals(client, orderId);
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'order.item_updated', 'order', $3)`,
        [restaurantId, actorStaffId, orderId]
      );

      row.subtotal_paise = totals.subtotalPaise;
      row.tax_paise = totals.taxPaise;
      row.total_paise = totals.totalPaise;
      const items = await this.loadOrderItems(client, orderId);
      return this.mapWaiterOrder(row, items);
    });

    if (this.events.onOrderUpdated) {
      await this.events.onOrderUpdated({
        restaurantId,
        tableSessionId: updated.tableSessionId,
        orderId: updated.id,
      });
    }
    return updated;
  }

  async removeOrderItem(
    restaurantId: string,
    actorStaffId: string,
    role: StaffRole,
    orderId: string,
    orderItemId: string
  ): Promise<WaiterOrderDto> {
    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      this.assertCanEditOrder(row, actorStaffId, role);

      const del = await client.query<{ id: string }>(
        `DELETE FROM order_items WHERE id = $1 AND order_id = $2 RETURNING id`,
        [orderItemId, orderId]
      );
      if (!del.rows[0]) {
        throw new OrderServiceError("ORDER_ITEM_NOT_FOUND", "Order item not found.", 404);
      }

      if (row.status === "Accepted") {
        await client.query(
          `UPDATE orders SET is_updated = true, updated_at = now() WHERE id = $1`,
          [orderId]
        );
      }

      const totals = await this.recalculateOrderTotals(client, orderId);
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'order.item_removed', 'order', $3)`,
        [restaurantId, actorStaffId, orderId]
      );

      row.subtotal_paise = totals.subtotalPaise;
      row.tax_paise = totals.taxPaise;
      row.total_paise = totals.totalPaise;
      const items = await this.loadOrderItems(client, orderId);
      return this.mapWaiterOrder(row, items);
    });

    if (this.events.onOrderUpdated) {
      await this.events.onOrderUpdated({
        restaurantId,
        tableSessionId: updated.tableSessionId,
        orderId: updated.id,
      });
    }
    return updated;
  }

  /**
   * Admin-only pre-preparation cancellation.
   * Serializes with Start Preparing via FOR UPDATE and checks payment_attempts.
   * Deletes temporary allergy_declarations in the same transaction.
   */
  async cancelOrder(
    restaurantId: string,
    adminStaffId: string,
    orderId: string,
    reason: string
  ): Promise<WaiterOrderDto> {
    const cleanReason = reason.trim();
    if (!cleanReason || cleanReason.length > 250) {
      throw new OrderServiceError(
        "REASON_REQUIRED",
        "A cancellation reason (1–250 characters) is required.",
        400
      );
    }

    const cancelled = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);

      if (!PRE_PREP_EDITABLE_STATUSES.has(row.status)) {
        throw new OrderServiceError(
          "CANCELLATION_BLOCKED_PREP_STARTED",
          `Cannot cancel: preparation already started (order status: ${row.status}).`,
          409
        );
      }

      // Any successful or pending payment on the session's bill blocks cancellation
      const blockingPayment = await client.query<{ id: string; status: string }>(
        `SELECT pa.id, pa.status
         FROM payment_attempts pa
         JOIN bills b ON b.restaurant_id = pa.restaurant_id AND b.id = pa.bill_id
         WHERE b.table_session_id = $1
           AND pa.status IN ('pending', 'succeeded')
         LIMIT 1`,
        [row.table_session_id]
      );
      if (blockingPayment.rows[0]) {
        throw new OrderServiceError(
          "CANCELLATION_BLOCKED_PAYMENT",
          `Cannot cancel: a ${blockingPayment.rows[0].status} payment exists on this table's bill.`,
          409
        );
      }

      // Only orders already accepted into kitchen need a kitchen cancel acknowledgement.
      await client.query(
        `UPDATE orders
         SET status = 'Cancelled',
             cancelled_by = $2,
             cancel_reason = $3,
             cancel_acknowledged_at = CASE WHEN status = 'Accepted' THEN NULL ELSE now() END,
             updated_at = now()
         WHERE id = $1`,
        [orderId, adminStaffId, cleanReason]
      );

      // Temporary allergy deletion on Cancelled
      await client.query(`DELETE FROM allergy_declarations WHERE order_id = $1`, [orderId]);

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
         VALUES ($1, 'staff', $2, 'order.cancelled', 'order', $3, $4)`,
        [restaurantId, adminStaffId, orderId, cleanReason]
      );

      row.status = "Cancelled";
      row.cancel_reason = cleanReason;
      row.allergy_details = null;
      const items = await this.loadOrderItems(client, orderId);
      return this.mapWaiterOrder(row, items);
    });

    if (this.events.onOrderCancelled) {
      await this.events.onOrderCancelled({
        restaurantId,
        tableSessionId: cancelled.tableSessionId,
        orderId: cancelled.id,
      });
    }
    return cancelled;
  }

  /**
   * Atomic transition to Preparing (locks order + kitchen ticket FOR UPDATE).
   * Used by kitchen preparation start and concurrency tests against cancelOrder / editOrderItem.
   */
  async transitionToPreparing(
    restaurantId: string,
    orderId: string
  ): Promise<void> {
    await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      if (row.status !== "Accepted") {
        throw new OrderServiceError(
          "INVALID_ORDER_STATE",
          `Cannot start preparing: order is ${row.status}.`,
          409
        );
      }
      await client.query(
        `UPDATE orders SET status = 'Preparing', updated_at = now() WHERE id = $1`,
        [orderId]
      );
    });
  }

  /**
   * Marks order Served and deletes temporary allergy_declarations in the same transaction.
   */
  async markOrderServed(
    restaurantId: string,
    actorStaffId: string,
    orderId: string,
    actorRole: StaffRole = "waiter"
  ): Promise<void> {
    let tableSessionId = "";
    await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockOrderForUpdate(client, orderId);
      const sessRes = await client.query<{ allergy_hold: boolean }>(
        `SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE`,
        [row.table_session_id]
      );
      if (sessRes.rows[0]?.allergy_hold) {
        throw new OrderServiceError(
          "ALLERGY_HOLD_ACTIVE",
          "Table has an active allergy hold. Do not serve until the waiter confirms.",
          409
        );
      }
      if (actorRole !== "admin" && row.assigned_waiter_id !== actorStaffId) {
        throw new OrderServiceError(
          "FORBIDDEN",
          "Only the waiter assigned to this table or an admin can mark an order Served.",
          403
        );
      }
      tableSessionId = row.table_session_id;
      if (row.status !== "Ready") {
        throw new OrderServiceError(
          "INVALID_ORDER_STATE",
          `Only Ready orders can be marked Served (current status: ${row.status}).`,
          409
        );
      }
      await client.query(
        `UPDATE orders SET status = 'Served', updated_at = now() WHERE id = $1`,
        [orderId]
      );
      await client.query(`DELETE FROM allergy_declarations WHERE order_id = $1`, [orderId]);
      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'order.served', 'order', $3)`,
        [restaurantId, actorStaffId, orderId]
      );
    });

    if (this.events.onOrderServed && tableSessionId) {
      await this.events.onOrderServed({
        restaurantId,
        tableSessionId,
        orderId,
      });
    }
  }

  async cleanupExpiredAllergies(): Promise<number> {
    const res = await this.pool.query<{ cleanup_expired_allergy_declarations: number }>(
      `SELECT app.cleanup_expired_allergy_declarations()`
    );
    return Number(res.rows[0]?.cleanup_expired_allergy_declarations ?? 0);
  }
}
