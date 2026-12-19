import type pg from "pg";
import { createE2eAdminClient } from "./seed-e2e.js";

/**
 * Runs a read-only query callback against the local E2E database.
 */
export async function queryE2eDb<T>(
  fn: (client: Pick<pg.Client, "query">) => Promise<T>
): Promise<T> {
  const client = await createE2eAdminClient();
  try {
    await client.query("BEGIN READ ONLY");
    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  } finally {
    await client.end();
  }
}

export interface DbMenuItemRow {
  id: string;
  nameEn: string;
  pricePaise: number;
  dietaryTag: string;
  isAvailable: boolean;
  allergenVerified: boolean;
  allergenTags: string[];
}

export async function getDbMenuItems(restaurantId: string): Promise<DbMenuItemRow[]> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{
      id: string;
      name_en: string;
      price_paise: number;
      dietary_tag: string;
      is_available: boolean;
      allergen_verified: boolean;
      allergen_tags: string[];
    }>(
      `SELECT id, name_en, price_paise, dietary_tag, is_available, allergen_verified, allergen_tags
       FROM menu_items
       WHERE restaurant_id = $1 AND is_active = true
       ORDER BY name_en ASC`,
      [restaurantId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      nameEn: r.name_en,
      pricePaise: Number(r.price_paise),
      dietaryTag: r.dietary_tag,
      isAvailable: Boolean(r.is_available),
      allergenVerified: Boolean(r.allergen_verified),
      allergenTags: r.allergen_tags ?? [],
    }));
  });
}

export interface DbCartItemRow {
  id: string;
  menuItemId: string;
  nameEn: string;
  unitPricePaise: number;
  quantity: number;
  notes: string;
}

export interface DbOpenCartState {
  cartId: string | null;
  version: number;
  items: DbCartItemRow[];
  totalQuantity: number;
  subtotalPaise: number;
  gstRateBps: number;
  estimatedTaxPaise: number;
  estimatedTotalPaise: number;
}

export async function getDbOpenCartState(
  restaurantId: string,
  tableSessionId: string
): Promise<DbOpenCartState> {
  return queryE2eDb(async (client) => {
    const outletRes = await client.query<{ gst_rate_bps: number }>(
      `SELECT gst_rate_bps
       FROM outlets
       WHERE restaurant_id = $1
       ORDER BY created_at ASC
       LIMIT 1`,
      [restaurantId]
    );
    const gstRateBps = Number(outletRes.rows[0]?.gst_rate_bps ?? 500);

    const cartRes = await client.query<{ id: string; version: number }>(
      `SELECT id, version
       FROM shared_carts
       WHERE table_session_id = $1 AND status = 'open'
       LIMIT 1`,
      [tableSessionId]
    );
    const cart = cartRes.rows[0];
    if (!cart) {
      return {
        cartId: null,
        version: 0,
        items: [],
        totalQuantity: 0,
        subtotalPaise: 0,
        gstRateBps,
        estimatedTaxPaise: 0,
        estimatedTotalPaise: 0,
      };
    }

    const itemsRes = await client.query<{
      id: string;
      menu_item_id: string;
      name_en: string;
      price_paise: number;
      quantity: number;
      notes: string;
    }>(
      `SELECT ci.id, ci.menu_item_id, m.name_en, m.price_paise, ci.quantity, ci.notes
       FROM shared_cart_items ci
       JOIN menu_items m ON m.id = ci.menu_item_id
       WHERE ci.cart_id = $1
       ORDER BY ci.created_at ASC, ci.id ASC`,
      [cart.id]
    );

    const items: DbCartItemRow[] = itemsRes.rows.map((r) => ({
      id: r.id,
      menuItemId: r.menu_item_id,
      nameEn: r.name_en,
      unitPricePaise: Number(r.price_paise),
      quantity: Number(r.quantity),
      notes: r.notes,
    }));

    const totalQuantity = items.reduce((sum, i) => sum + i.quantity, 0);
    const subtotalPaise = items.reduce((sum, i) => sum + i.unitPricePaise * i.quantity, 0);
    const estimatedTaxPaise = Math.round((subtotalPaise * gstRateBps) / 10000);

    return {
      cartId: cart.id,
      version: Number(cart.version),
      items,
      totalQuantity,
      subtotalPaise,
      gstRateBps,
      estimatedTaxPaise,
      estimatedTotalPaise: subtotalPaise + estimatedTaxPaise,
    };
  });
}

export async function getDbOrderCountForSession(tableSessionId: string): Promise<number> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM orders WHERE table_session_id = $1`,
      [tableSessionId]
    );
    return Number(res.rows[0]?.cnt ?? 0);
  });
}

export interface DbOrderItemRow {
  id: string;
  menuItemId: string;
  itemNameSnapshot: string;
  unitPricePaise: number;
  quantity: number;
  notes: string | null;
}

export interface DbOrderRow {
  id: string;
  status: string;
  allergyHold: boolean;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  items: DbOrderItemRow[];
}

export async function getDbOrdersForSession(tableSessionId: string): Promise<DbOrderRow[]> {
  return queryE2eDb(async (client) => {
    const ordersRes = await client.query<{
      id: string;
      status: string;
      allergy_hold: boolean;
      subtotal_paise: number;
      tax_paise: number;
      total_paise: number;
    }>(
      `SELECT id, status, allergy_hold, subtotal_paise, tax_paise, total_paise
       FROM orders
       WHERE table_session_id = $1
       ORDER BY created_at ASC`,
      [tableSessionId]
    );

    const out: DbOrderRow[] = [];
    for (const o of ordersRes.rows) {
      const itemsRes = await client.query<{
        id: string;
        menu_item_id: string;
        item_name_snapshot: string;
        unit_price_paise: number;
        quantity: number;
        notes: string | null;
      }>(
        `SELECT id, menu_item_id, item_name_snapshot, unit_price_paise, quantity, notes
         FROM order_items
         WHERE order_id = $1
         ORDER BY id ASC`,
        [o.id]
      );
      out.push({
        id: o.id,
        status: o.status,
        allergyHold: Boolean(o.allergy_hold),
        subtotalPaise: Number(o.subtotal_paise),
        taxPaise: Number(o.tax_paise),
        totalPaise: Number(o.total_paise),
        items: itemsRes.rows.map((i) => ({
          id: i.id,
          menuItemId: i.menu_item_id,
          itemNameSnapshot: i.item_name_snapshot,
          unitPricePaise: Number(i.unit_price_paise),
          quantity: Number(i.quantity),
          notes: i.notes,
        })),
      });
    }
    return out;
  });
}

export async function getDbKitchenTicketsForOrder(
  orderId: string
): Promise<Array<{ id: string; orderId: string; state: string }>> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{ id: string; status: string }>(
      `SELECT id, status
       FROM orders
       WHERE id = $1
         AND (
           status IN ('Accepted', 'Preparing', 'Ready')
           OR (status = 'Cancelled' AND cancel_acknowledged_at IS NULL)
         )
       ORDER BY created_at ASC`,
      [orderId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      orderId: r.id,
      state:
        r.status === "Accepted"
          ? "queued"
          : r.status === "Preparing"
            ? "preparing"
            : r.status === "Ready"
              ? "ready"
              : "cancelled",
    }));
  });
}

export async function getDbAllergyDeclarationsForOrder(
  orderId: string
): Promise<Array<{ id: string; detailsText: string }>> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{ id: string; details_text: string }>(
      `SELECT id, details_text
       FROM allergy_declarations
       WHERE order_id = $1`,
      [orderId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      detailsText: r.details_text,
    }));
  });
}

export async function getDbTableSessionAllergyHold(tableSessionId: string): Promise<{
  allergyHold: boolean;
  allergyHoldClearedBy: string | null;
}> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{
      allergy_hold: boolean;
      allergy_hold_cleared_by: string | null;
    }>(
      `SELECT allergy_hold, allergy_hold_cleared_by
       FROM table_sessions
       WHERE id = $1`,
      [tableSessionId]
    );
    return {
      allergyHold: Boolean(res.rows[0]?.allergy_hold),
      allergyHoldClearedBy: res.rows[0]?.allergy_hold_cleared_by ?? null,
    };
  });
}

export interface DbBillRow {
  id: string;
  status: string;
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
  gstRateBps: number;
  paidMethod: string | null;
  billRequestedAt: string | null;
  cashCollectedAt: string | null;
  cashCollectedBy: string | null;
}

export async function getDbBillForSession(tableSessionId: string): Promise<DbBillRow | null> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{
      id: string;
      status: string;
      subtotal_paise: number;
      tax_paise: number;
      total_paise: number;
      gst_rate_bps: number;
      paid_method: string | null;
      bill_requested_at: Date | null;
      cash_collected_at: Date | null;
      cash_collected_by: string | null;
    }>(
      `SELECT b.id, b.status, b.subtotal_paise, b.tax_paise, b.total_paise,
              o.gst_rate_bps, b.paid_method, b.bill_requested_at,
              b.cash_collected_at, b.cash_collected_by
       FROM bills b
       JOIN table_sessions ts ON ts.id = b.table_session_id
       JOIN tables t ON t.id = ts.table_id
       JOIN outlets o ON o.id = t.outlet_id
       WHERE b.table_session_id = $1
       ORDER BY b.created_at DESC
       LIMIT 1`,
      [tableSessionId]
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: r.id,
      status: r.status,
      subtotalPaise: Number(r.subtotal_paise),
      taxPaise: Number(r.tax_paise),
      totalPaise: Number(r.total_paise),
      gstRateBps: Number(r.gst_rate_bps),
      paidMethod: r.paid_method,
      billRequestedAt: r.bill_requested_at ? new Date(r.bill_requested_at).toISOString() : null,
      cashCollectedAt: r.cash_collected_at ? new Date(r.cash_collected_at).toISOString() : null,
      cashCollectedBy: r.cash_collected_by,
    };
  });
}

export interface DbPaymentAttemptRow {
  id: string;
  method: string;
  amountPaise: number;
  status: string;
  provider: string;
  providerPaymentId: string | null;
}

export async function getDbPaymentAttemptsForBill(
  billId: string
): Promise<DbPaymentAttemptRow[]> {
  return queryE2eDb(async (client) => {
    const res = await client.query<{
      id: string;
      method: string;
      amount_paise: number;
      status: string;
      provider: string;
      provider_payment_id: string | null;
    }>(
      `SELECT id, method, amount_paise, status, provider, provider_payment_id
       FROM payment_attempts
       WHERE bill_id = $1
       ORDER BY created_at ASC, id ASC`,
      [billId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      method: r.method,
      amountPaise: Number(r.amount_paise),
      status: r.status,
      provider: r.provider,
      providerPaymentId: r.provider_payment_id,
    }));
  });
}

export interface DbTableState {
  status: string;
  activeSessionId: string | null;
  activeJoinCode: string | null;
  closedSessionCount: number;
}

export async function getDbTableState(tableId: string): Promise<DbTableState | null> {
  return queryE2eDb(async (client) => {
    const tRes = await client.query<{ status: string }>(
      `SELECT status FROM tables WHERE id = $1`,
      [tableId]
    );
    const tbl = tRes.rows[0];
    if (!tbl) return null;

    const sRes = await client.query<{
      id: string;
      join_code: string;
      status: string;
    }>(
      `SELECT id, join_code, status
       FROM table_sessions
       WHERE table_id = $1`,
      [tableId]
    );
    const active = sRes.rows.find((r) => r.status === "active") ?? null;
    const closedCount = sRes.rows.filter((r) => r.status === "closed").length;

    return {
      status: tbl.status,
      activeSessionId: active?.id ?? null,
      activeJoinCode: active?.join_code ?? null,
      closedSessionCount: closedCount,
    };
  });
}
