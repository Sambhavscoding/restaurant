import type { Pool } from "pg";
import type {
  KitchenTicketDto,
  KitchenTicketState,
  OrderItemDto,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";

export class KitchenServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "KitchenServiceError";
  }
}

export interface KitchenEventListener {
  onTicketStarted?: (event: {
    restaurantId: string;
    tableSessionId: string;
    ticketId: string;
    orderId: string;
    expectedReadyAt: string;
  }) => void | Promise<void>;
  onTicketReady?: (event: {
    restaurantId: string;
    tableSessionId: string;
    ticketId: string;
    orderId: string;
  }) => void | Promise<void>;
  onTicketCancelAcknowledged?: (event: {
    restaurantId: string;
    tableSessionId: string;
    ticketId: string;
    orderId: string;
  }) => void | Promise<void>;
}

interface KitchenTicketJoinedRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  table_session_id: string;
  table_id: string;
  table_number: string;
  is_updated: boolean;
  allergy_hold: boolean;
  session_allergy_hold?: boolean;
  allergy_details: string | null;
  order_status: string;
  expected_ready_at: Date | null;
  cancel_acknowledged_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function orderStatusToTicketState(orderStatus: string): KitchenTicketState {
  switch (orderStatus) {
    case "Accepted":
      return "queued";
    case "Preparing":
      return "preparing";
    case "Ready":
      return "ready";
    case "Cancelled":
      return "cancelled";
    default:
      return "queued";
  }
}

interface OrderItemRow {
  id: string;
  order_id: string;
  menu_item_id: string;
  item_name_snapshot: string;
  unit_price_paise: number;
  quantity: number;
  notes: string | null;
  gst_rate_bps: number;
}

function mapOrderItem(row: OrderItemRow): OrderItemDto {
  return {
    id: row.id,
    menuItemId: row.menu_item_id,
    itemNameSnapshot: row.item_name_snapshot,
    unitPricePaise: row.unit_price_paise,
    quantity: row.quantity,
    notes: row.notes,
    gstRateBps: row.gst_rate_bps,
  };
}

function mapKitchenTicket(row: KitchenTicketJoinedRow, items: OrderItemDto[]): KitchenTicketDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    tableSessionId: row.table_session_id,
    tableId: row.table_id,
    tableNumber: row.table_number,
    state: orderStatusToTicketState(row.order_status),
    isUpdated: row.is_updated,
    allergyHold: row.allergy_hold,
    sessionAllergyHold: Boolean(row.session_allergy_hold),
    allergyDetails: row.allergy_details,
    expectedReadyAt: row.expected_ready_at ? new Date(row.expected_ready_at).toISOString() : null,
    cancelAcknowledgedAt: row.cancel_acknowledged_at
      ? new Date(row.cancel_acknowledged_at).toISOString()
      : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    items,
  };
}

export class KitchenService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly events: KitchenEventListener = {}
  ) {}

  private async loadTicketItems(
    client: QueryableClient,
    restaurantId: string,
    orderIds: string[]
  ): Promise<Map<string, OrderItemDto[]>> {
    const map = new Map<string, OrderItemDto[]>();
    if (orderIds.length === 0) return map;

    const res = await client.query<OrderItemRow>(
      `SELECT id, order_id, menu_item_id, item_name_snapshot, unit_price_paise, quantity, notes, gst_rate_bps
       FROM order_items
       WHERE restaurant_id = $1 AND order_id = ANY($2::uuid[])
       ORDER BY id ASC`,
      [restaurantId, orderIds]
    );

    for (const row of res.rows) {
      const list = map.get(row.order_id) ?? [];
      list.push(mapOrderItem(row));
      map.set(row.order_id, list);
    }
    return map;
  }

  private async lockTicketWithOrder(
    client: QueryableClient,
    ticketId: string
  ): Promise<KitchenTicketJoinedRow> {
    const res = await client.query<KitchenTicketJoinedRow>(
      `SELECT
         o.id,
         o.restaurant_id,
         o.id AS order_id,
         o.table_session_id,
         ts.table_id,
         t.table_number,
         o.is_updated,
         o.allergy_hold,
         ts.allergy_hold AS session_allergy_hold,
         ad.details_text AS allergy_details,
         o.status AS order_status,
         o.expected_ready_at,
         o.cancel_acknowledged_at,
         o.created_at,
         o.updated_at
       FROM orders o
       JOIN table_sessions ts ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
       JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
       LEFT JOIN allergy_declarations ad
         ON ad.restaurant_id = o.restaurant_id AND ad.order_id = o.id
       WHERE o.id = $1
       FOR UPDATE OF o`,
      [ticketId]
    );
    const row = res.rows[0];
    if (!row) {
      throw new KitchenServiceError("TICKET_NOT_FOUND", "Kitchen ticket not found.", 404);
    }
    return row;
  }

  async listTickets(restaurantId: string): Promise<KitchenTicketDto[]> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<KitchenTicketJoinedRow>(
        `SELECT
           o.id,
           o.restaurant_id,
           o.id AS order_id,
           o.table_session_id,
           ts.table_id,
           t.table_number,
           o.is_updated,
           o.allergy_hold,
           ts.allergy_hold AS session_allergy_hold,
           ad.details_text AS allergy_details,
           o.status AS order_status,
           o.expected_ready_at,
           o.cancel_acknowledged_at,
           o.created_at,
           o.updated_at
         FROM orders o
         JOIN table_sessions ts ON ts.restaurant_id = o.restaurant_id AND ts.id = o.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         LEFT JOIN allergy_declarations ad
           ON ad.restaurant_id = o.restaurant_id AND ad.order_id = o.id
         WHERE o.status IN ('Accepted', 'Preparing', 'Ready')
            OR (o.status = 'Cancelled' AND o.cancel_acknowledged_at IS NULL)
         ORDER BY o.created_at ASC, o.id ASC`
      );

      const itemsByOrder = await this.loadTicketItems(
        client,
        restaurantId,
        res.rows.map((r) => r.order_id)
      );

      return res.rows.map((row) => mapKitchenTicket(row, itemsByOrder.get(row.order_id) ?? []));
    });
  }

  async startTicket(
    restaurantId: string,
    staffId: string,
    ticketId: string
  ): Promise<KitchenTicketDto> {
    const started = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockTicketWithOrder(client, ticketId);

      const sessRes = await client.query<{ allergy_hold: boolean }>(
        `SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE`,
        [row.table_session_id]
      );
      if (sessRes.rows[0]?.allergy_hold) {
        throw new KitchenServiceError(
          "ALLERGY_HOLD_ACTIVE",
          "Table has an active allergy hold. Wait for the waiter to confirm before starting preparation.",
          409
        );
      }

      if (row.order_status !== "Accepted") {
        throw new KitchenServiceError(
          "INVALID_TICKET_STATE",
          `Cannot start ticket in state "${orderStatusToTicketState(row.order_status)}" (order status: "${row.order_status}").`,
          409
        );
      }

      const prepRes = await client.query<{ max_prep_minutes: number | null }>(
        `SELECT COALESCE(MAX(mi.prep_minutes), 10)::int AS max_prep_minutes
         FROM order_items oi
         JOIN menu_items mi
           ON mi.restaurant_id = oi.restaurant_id
          AND mi.id = oi.menu_item_id
         WHERE oi.order_id = $1`,
        [row.order_id]
      );
      const rawMinutes = prepRes.rows[0]?.max_prep_minutes ?? 10;
      const prepMinutes = rawMinutes > 0 ? rawMinutes : 10;

      const updatedRes = await client.query<{
        expected_ready_at: Date;
        updated_at: Date;
      }>(
        `UPDATE orders
         SET status = 'Preparing',
             expected_ready_at = now() + ($2 * interval '1 minute'),
             updated_at = now()
         WHERE id = $1
         RETURNING expected_ready_at, updated_at`,
        [row.order_id, prepMinutes]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'kitchen.ticket_started', 'order', $3)`,
        [restaurantId, staffId, row.order_id]
      );

      row.order_status = "Preparing";
      row.expected_ready_at = updatedRes.rows[0]!.expected_ready_at;
      row.updated_at = updatedRes.rows[0]!.updated_at;

      const itemsByOrder = await this.loadTicketItems(client, restaurantId, [row.order_id]);
      return mapKitchenTicket(row, itemsByOrder.get(row.order_id) ?? []);
    });

    if (this.events.onTicketStarted && started.expectedReadyAt) {
      await this.events.onTicketStarted({
        restaurantId,
        tableSessionId: started.tableSessionId,
        ticketId: started.id,
        orderId: started.orderId,
        expectedReadyAt: started.expectedReadyAt,
      });
    }

    return started;
  }

  async markTicketReady(
    restaurantId: string,
    staffId: string,
    ticketId: string
  ): Promise<KitchenTicketDto> {
    const ready = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockTicketWithOrder(client, ticketId);

      if (row.order_status !== "Preparing") {
        throw new KitchenServiceError(
          "INVALID_TICKET_STATE",
          `Only preparing tickets can be marked ready (current state: "${orderStatusToTicketState(row.order_status)}").`,
          409
        );
      }

      const updatedRes = await client.query<{ updated_at: Date }>(
        `UPDATE orders
         SET status = 'Ready',
             updated_at = now()
         WHERE id = $1
         RETURNING updated_at`,
        [row.order_id]
      );

      await client.query(
        `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
         VALUES ($1, 'staff', $2, 'kitchen.ticket_ready', 'order', $3)`,
        [restaurantId, staffId, row.order_id]
      );

      row.order_status = "Ready";
      row.updated_at = updatedRes.rows[0]!.updated_at;

      const itemsByOrder = await this.loadTicketItems(client, restaurantId, [row.order_id]);
      return mapKitchenTicket(row, itemsByOrder.get(row.order_id) ?? []);
    });

    if (this.events.onTicketReady) {
      await this.events.onTicketReady({
        restaurantId,
        tableSessionId: ready.tableSessionId,
        ticketId: ready.id,
        orderId: ready.orderId,
      });
    }

    return ready;
  }

  async acknowledgeCancelledTicket(
    restaurantId: string,
    staffId: string,
    ticketId: string
  ): Promise<KitchenTicketDto> {
    const acknowledged = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const row = await this.lockTicketWithOrder(client, ticketId);

      if (row.order_status !== "Cancelled") {
        throw new KitchenServiceError(
          "INVALID_TICKET_STATE",
          `Only cancelled tickets can be acknowledged (current state: "${orderStatusToTicketState(row.order_status)}").`,
          409
        );
      }

      if (!row.cancel_acknowledged_at) {
        const updatedRes = await client.query<{
          cancel_acknowledged_at: Date;
          updated_at: Date;
        }>(
          `UPDATE orders
           SET cancel_acknowledged_at = now(),
               updated_at = now()
           WHERE id = $1
           RETURNING cancel_acknowledged_at, updated_at`,
          [row.order_id]
        );

        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
           VALUES ($1, 'staff', $2, 'kitchen.ticket_cancel_acknowledged', 'order', $3)`,
          [restaurantId, staffId, row.order_id]
        );

        row.cancel_acknowledged_at = updatedRes.rows[0]!.cancel_acknowledged_at;
        row.updated_at = updatedRes.rows[0]!.updated_at;
      }

      const itemsByOrder = await this.loadTicketItems(client, restaurantId, [row.order_id]);
      return mapKitchenTicket(row, itemsByOrder.get(row.order_id) ?? []);
    });

    if (this.events.onTicketCancelAcknowledged) {
      await this.events.onTicketCancelAcknowledged({
        restaurantId,
        tableSessionId: acknowledged.tableSessionId,
        ticketId: acknowledged.id,
        orderId: acknowledged.orderId,
      });
    }

    return acknowledged;
  }
}
