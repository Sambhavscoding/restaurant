import type { Pool } from "pg";
import type {
  AddCartItemRequest,
  ApplyCartProposalRequest,
  CartProposalDto,
  CartProposalOperation,
  CreateCartProposalRequest,
  DietaryTag,
  OrderDto,
  OrderItemDto,
  OrderStatus,
  SubmitCartRequest,
  TableCartDto,
  TableCartItemDto,
  UpdateCartItemRequest,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import { MenuService } from "../menu/menu.service.js";

export const MAX_CART_ROW_QUANTITY = 20;
export const MAX_CART_TOTAL_ITEMS = 50;
const PROPOSAL_TTL_MINUTES = 10;
const GST_NOTICE = "dummy value, to be confirmed";

export class CartServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
  }
}

export class CartVersionConflictError extends CartServiceError {
  constructor(public readonly latestCart: TableCartDto) {
    super(
      "CART_VERSION_CONFLICT",
      "The cart changed. Review it and try again.",
      409
    );
  }
}

export interface CartEventListener {
  onCartUpdated?: (event: {
    restaurantId: string;
    tableSessionId: string;
    version: number;
  }) => void | Promise<void>;
  onOrderSubmitted?: (event: {
    restaurantId: string;
    tableSessionId: string;
    orderId: string;
    status: OrderStatus;
    allergyHold: boolean;
  }) => void | Promise<void>;
}

interface CartRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  version: number;
  status: "open" | "submitted";
  updated_at: Date;
}

interface CartItemJoinedRow {
  id: string;
  menu_item_id: string;
  name_en: string;
  name_hi: string | null;
  name_bn: string | null;
  price_paise: number;
  quantity: number;
  notes: string;
  dietary_tag: DietaryTag;
  allergen_verified: boolean;
  verified_allergen_tags: string[];
}

interface ProposalRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  base_cart_version: number;
  operations: CartProposalOperation[];
  expires_at: Date;
  applied_at: Date | null;
  applied_cart_version: number | null;
}

interface OrderRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  cart_id: string | null;
  cart_version: number | null;
  status: OrderStatus;
  allergy_hold: boolean;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  created_at: Date;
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

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

function normalizeNotes(notes?: string): string {
  return (notes ?? "").trim().slice(0, 200);
}

export function computeTaxPaise(subtotalPaise: number, gstRateBps: number): number {
  return Math.round((subtotalPaise * gstRateBps) / 10000);
}

export class CartsService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly menuService: MenuService,
    private readonly events: CartEventListener = {},
    private readonly isRecoveryActive?: (restaurantId: string) => Promise<boolean>
  ) {}

  private async getOutletGstRateBps(client: QueryableClient): Promise<number> {
    const res = await client.query<{ gst_rate_bps: number }>(
      `SELECT gst_rate_bps FROM outlets ORDER BY created_at ASC LIMIT 1`
    );
    return Number(res.rows[0]?.gst_rate_bps ?? 500);
  }

  private async loadCartDto(
    client: QueryableClient,
    restaurantId: string,
    tableSessionId: string,
    cart: CartRow | null
  ): Promise<TableCartDto> {
    const [gstRateBps, holdRes] = await Promise.all([
      this.getOutletGstRateBps(client),
      client.query<{ allergy_hold: boolean; ai_chat_enabled?: boolean }>(
        `SELECT ts.allergy_hold, r.ai_chat_enabled
         FROM table_sessions ts
         JOIN restaurants r ON r.id = ts.restaurant_id
         WHERE ts.id = $1`,
        [tableSessionId]
      ),
    ]);
    const allergyHold = Boolean(holdRes.rows[0]?.allergy_hold);
    const aiChatEnabled = holdRes.rows[0]?.ai_chat_enabled !== false;
    if (!cart) {
      return {
        id: null,
        restaurantId,
        tableSessionId,
        version: 0,
        status: "open",
        allergyHold,
        aiChatEnabled,
        items: [],
        subtotalPaise: 0,
        gstRateBps,
        gstNotice: GST_NOTICE,
        estimatedTaxPaise: 0,
        estimatedTotalPaise: 0,
        updatedAt: null,
      };
    }

    const itemsRes = await client.query<CartItemJoinedRow>(
      `SELECT ci.id, ci.menu_item_id, m.name_en, m.name_hi, m.name_bn,
              m.price_paise, ci.quantity, ci.notes, m.dietary_tag,
              m.allergen_verified,
              CASE WHEN m.allergen_verified THEN COALESCE(m.allergen_tags, '{}'::text[]) ELSE '{}'::text[] END AS verified_allergen_tags
       FROM shared_cart_items ci
       JOIN menu_items m
         ON m.restaurant_id = ci.restaurant_id AND m.id = ci.menu_item_id
       WHERE ci.cart_id = $1
       ORDER BY ci.created_at ASC, ci.id ASC`,
      [cart.id]
    );

    const items: TableCartItemDto[] = itemsRes.rows.map((r) => ({
      id: r.id,
      menuItemId: r.menu_item_id,
      nameEn: r.name_en,
      nameHi: r.name_hi,
      nameBn: r.name_bn,
      unitPricePaise: r.price_paise,
      quantity: r.quantity,
      notes: r.notes,
      dietaryTag: r.dietary_tag,
      allergenVerified: Boolean(r.allergen_verified),
      verifiedAllergenTags: r.allergen_verified ? (r.verified_allergen_tags ?? []) : [],
    }));

    const subtotalPaise = items.reduce(
      (sum, item) => sum + item.unitPricePaise * item.quantity,
      0
    );
    const estimatedTaxPaise = computeTaxPaise(subtotalPaise, gstRateBps);

    return {
      id: cart.id,
      restaurantId,
      tableSessionId,
      version: cart.version,
      status: cart.status,
      allergyHold,
      aiChatEnabled,
      items,
      subtotalPaise,
      gstRateBps,
      gstNotice: GST_NOTICE,
      estimatedTaxPaise,
      estimatedTotalPaise: subtotalPaise + estimatedTaxPaise,
      updatedAt: new Date(cart.updated_at).toISOString(),
    };
  }

  private async lockOpenCart(
    client: QueryableClient,
    tableSessionId: string
  ): Promise<CartRow | null> {
    const res = await client.query<CartRow>(
      `SELECT id, restaurant_id, table_session_id, version, status, updated_at
       FROM shared_carts
       WHERE table_session_id = $1 AND status = 'open'
       FOR UPDATE`,
      [tableSessionId]
    );
    return res.rows[0] ?? null;
  }

  private async getOrCreateOpenCartForMutation(
    client: QueryableClient,
    restaurantId: string,
    tableSessionId: string,
    expectedVersion: number
  ): Promise<CartRow> {
    let cart = await this.lockOpenCart(client, tableSessionId);
    if (!cart) {
      if (expectedVersion !== 0) {
        const empty = await this.loadCartDto(client, restaurantId, tableSessionId, null);
        throw new CartVersionConflictError(empty);
      }
      try {
        const ins = await client.query<CartRow>(
          `INSERT INTO shared_carts (restaurant_id, table_session_id, version, status)
           VALUES ($1, $2, 1, 'open')
           RETURNING id, restaurant_id, table_session_id, version, status, updated_at`,
          [restaurantId, tableSessionId]
        );
        return ins.rows[0];
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          cart = await this.lockOpenCart(client, tableSessionId);
          if (cart) {
            const latest = await this.loadCartDto(client, restaurantId, tableSessionId, cart);
            throw new CartVersionConflictError(latest);
          }
        }
        throw err;
      }
    }

    if (cart.version !== expectedVersion) {
      const latest = await this.loadCartDto(client, restaurantId, tableSessionId, cart);
      throw new CartVersionConflictError(latest);
    }

    return cart;
  }

  private async bumpCartVersion(
    client: QueryableClient,
    cartId: string
  ): Promise<CartRow> {
    const res = await client.query<CartRow>(
      `UPDATE shared_carts
       SET version = version + 1, updated_at = now()
       WHERE id = $1
       RETURNING id, restaurant_id, table_session_id, version, status, updated_at`,
      [cartId]
    );
    return res.rows[0];
  }

  async getOpenCart(restaurantId: string, tableSessionId: string): Promise<TableCartDto> {
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const res = await client.query<CartRow>(
        `SELECT id, restaurant_id, table_session_id, version, status, updated_at
         FROM shared_carts
         WHERE table_session_id = $1 AND status = 'open'
         LIMIT 1`,
        [tableSessionId]
      );
      return this.loadCartDto(client, restaurantId, tableSessionId, res.rows[0] ?? null);
    });
  }

  async addItem(
    restaurantId: string,
    tableSessionId: string,
    input: AddCartItemRequest
  ): Promise<TableCartDto> {
    const qty = Number(input.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_ROW_QUANTITY) {
      throw new CartServiceError(
        "INVALID_QUANTITY",
        `Quantity must be an integer between 1 and ${MAX_CART_ROW_QUANTITY}.`,
        400
      );
    }
    const notes = normalizeNotes(input.notes);

    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const cart = await this.getOrCreateOpenCartForMutation(
        client,
        restaurantId,
        tableSessionId,
        Number(input.expectedVersion)
      );

      await this.menuService.assertItemsAvailable(client, restaurantId, [input.menuItemId]);

      const existingTotalRes = await client.query<{ total_qty: string | number }>(
        `SELECT COALESCE(SUM(quantity), 0)::int AS total_qty
         FROM shared_cart_items
         WHERE cart_id = $1`,
        [cart.id]
      );
      const currentTotal = Number(existingTotalRes.rows[0]?.total_qty ?? 0);
      if (currentTotal + qty > MAX_CART_TOTAL_ITEMS) {
        throw new CartServiceError(
          "CART_LIMIT_EXCEEDED",
          `Cart cannot exceed ${MAX_CART_TOTAL_ITEMS} total items. Ask a waiter for larger group orders.`,
          400
        );
      }

      const existingRow = await client.query<{ id: string; quantity: number }>(
        `SELECT id, quantity
         FROM shared_cart_items
         WHERE cart_id = $1 AND menu_item_id = $2 AND notes = $3`,
        [cart.id, input.menuItemId, notes]
      );
      if (existingRow.rows[0]) {
        const nextQty = existingRow.rows[0].quantity + qty;
        if (nextQty > MAX_CART_ROW_QUANTITY) {
          throw new CartServiceError(
            "ROW_LIMIT_EXCEEDED",
            `Maximum quantity per item is ${MAX_CART_ROW_QUANTITY}.`,
            400
          );
        }
        await client.query(
          `UPDATE shared_cart_items SET quantity = $2, updated_at = now() WHERE id = $1`,
          [existingRow.rows[0].id, nextQty]
        );
      } else {
        await client.query(
          `INSERT INTO shared_cart_items (restaurant_id, cart_id, menu_item_id, quantity, notes)
           VALUES ($1, $2, $3, $4, $5)`,
          [restaurantId, cart.id, input.menuItemId, qty, notes]
        );
      }

      const bumped = await this.bumpCartVersion(client, cart.id);
      return this.loadCartDto(client, restaurantId, tableSessionId, bumped);
    });

    if (this.events.onCartUpdated) {
      await this.events.onCartUpdated({
        restaurantId,
        tableSessionId,
        version: updated.version,
      });
    }
    return updated;
  }

  async updateItem(
    restaurantId: string,
    tableSessionId: string,
    cartItemId: string,
    input: UpdateCartItemRequest,
    options: { staffActorId?: string; allowTotalOverride?: boolean } = {}
  ): Promise<TableCartDto> {
    const qty = Number(input.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_ROW_QUANTITY) {
      throw new CartServiceError(
        "INVALID_QUANTITY",
        `Quantity must be an integer between 1 and ${MAX_CART_ROW_QUANTITY}.`,
        400
      );
    }

    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const cart = await this.lockOpenCart(client, tableSessionId);
      if (!cart) {
        const empty = await this.loadCartDto(client, restaurantId, tableSessionId, null);
        throw new CartVersionConflictError(empty);
      }
      if (cart.version !== Number(input.expectedVersion)) {
        const latest = await this.loadCartDto(client, restaurantId, tableSessionId, cart);
        throw new CartVersionConflictError(latest);
      }

      const rowRes = await client.query<{ id: string; menu_item_id: string; quantity: number; notes: string }>(
        `SELECT id, menu_item_id, quantity, notes
         FROM shared_cart_items
         WHERE id = $1 AND cart_id = $2`,
        [cartItemId, cart.id]
      );
      const itemRow = rowRes.rows[0];
      if (!itemRow) {
        throw new CartServiceError("CART_ITEM_NOT_FOUND", "Cart item not found.", 404);
      }

      if (!options.allowTotalOverride) {
        const existingTotalRes = await client.query<{ total_qty: string | number }>(
          `SELECT COALESCE(SUM(quantity), 0)::int AS total_qty
           FROM shared_cart_items WHERE cart_id = $1`,
          [cart.id]
        );
        const currentTotal = Number(existingTotalRes.rows[0]?.total_qty ?? 0);
        if (currentTotal - itemRow.quantity + qty > MAX_CART_TOTAL_ITEMS) {
          throw new CartServiceError(
            "CART_LIMIT_EXCEEDED",
            `Cart cannot exceed ${MAX_CART_TOTAL_ITEMS} total items.`,
            400
          );
        }
      }

      const nextNotes = input.notes !== undefined ? normalizeNotes(input.notes) : itemRow.notes;
      await client.query(
        `UPDATE shared_cart_items SET quantity = $2, notes = $3, updated_at = now() WHERE id = $1`,
        [cartItemId, qty, nextNotes]
      );

      if (options.staffActorId) {
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
           VALUES ($1, 'staff', $2, 'cart_item.staff_updated', 'shared_cart_item', $3)`,
          [restaurantId, options.staffActorId, cartItemId]
        );
      }

      const bumped = await this.bumpCartVersion(client, cart.id);
      return this.loadCartDto(client, restaurantId, tableSessionId, bumped);
    });

    if (this.events.onCartUpdated) {
      await this.events.onCartUpdated({
        restaurantId,
        tableSessionId,
        version: updated.version,
      });
    }
    return updated;
  }

  async removeItem(
    restaurantId: string,
    tableSessionId: string,
    cartItemId: string,
    expectedVersion: number,
    options: { staffActorId?: string } = {}
  ): Promise<TableCartDto> {
    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const cart = await this.lockOpenCart(client, tableSessionId);
      if (!cart) {
        const empty = await this.loadCartDto(client, restaurantId, tableSessionId, null);
        throw new CartVersionConflictError(empty);
      }
      if (cart.version !== Number(expectedVersion)) {
        const latest = await this.loadCartDto(client, restaurantId, tableSessionId, cart);
        throw new CartVersionConflictError(latest);
      }

      const delRes = await client.query<{ id: string }>(
        `DELETE FROM shared_cart_items WHERE id = $1 AND cart_id = $2 RETURNING id`,
        [cartItemId, cart.id]
      );
      if (!delRes.rows[0]) {
        throw new CartServiceError("CART_ITEM_NOT_FOUND", "Cart item not found.", 404);
      }

      if (options.staffActorId) {
        await client.query(
          `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id)
           VALUES ($1, 'staff', $2, 'cart_item.staff_removed', 'shared_cart_item', $3)`,
          [restaurantId, options.staffActorId, cartItemId]
        );
      }

      const bumped = await this.bumpCartVersion(client, cart.id);
      return this.loadCartDto(client, restaurantId, tableSessionId, bumped);
    });

    if (this.events.onCartUpdated) {
      await this.events.onCartUpdated({
        restaurantId,
        tableSessionId,
        version: updated.version,
      });
    }
    return updated;
  }

  private async assertSessionNotAllergyHeld(
    client: QueryableClient,
    tableSessionId: string
  ): Promise<void> {
    const res = await client.query<{ allergy_hold: boolean }>(
      `SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE`,
      [tableSessionId]
    );
    if (res.rows[0]?.allergy_hold) {
      throw new CartServiceError(
        "ALLERGY_HOLD_ACTIVE",
        "Your table is on an allergy check hold. Please wait for your waiter to confirm with the kitchen.",
        409
      );
    }
  }

  async createProposal(
    restaurantId: string,
    tableSessionId: string,
    input: CreateCartProposalRequest
  ): Promise<CartProposalDto> {
    if (!Array.isArray(input.operations) || input.operations.length === 0) {
      throw new CartServiceError(
        "EMPTY_PROPOSAL",
        "At least one cart operation is required in a proposal.",
        400
      );
    }

    const expiresAt = new Date(Date.now() + PROPOSAL_TTL_MINUTES * 60 * 1000);
    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      await this.assertSessionNotAllergyHeld(client, tableSessionId);
      const ins = await client.query<ProposalRow>(
        `INSERT INTO cart_proposals (restaurant_id, table_session_id, base_cart_version, operations, expires_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         RETURNING id, restaurant_id, table_session_id, base_cart_version, operations, expires_at, applied_at, applied_cart_version`,
        [
          restaurantId,
          tableSessionId,
          Number(input.baseCartVersion),
          JSON.stringify(input.operations),
          expiresAt,
        ]
      );
      const row = ins.rows[0];
      const itemIds = row.operations.map((op) => op.menuItemId).filter(Boolean);
      const itemMetaById = new Map<string, { name_en: string; price_paise: number }>();
      if (itemIds.length > 0) {
        const metaRes = await client.query<{ id: string; name_en: string; price_paise: number }>(
          `SELECT id, name_en, price_paise FROM menu_items WHERE id = ANY($1::uuid[])`,
          [itemIds]
        );
        for (const m of metaRes.rows) {
          itemMetaById.set(m.id, { name_en: m.name_en, price_paise: m.price_paise });
        }
      }
      const summaryLines = row.operations.map((op) => {
        const meta = itemMetaById.get(op.menuItemId);
        const label = meta ? meta.name_en : `item ${op.menuItemId}`;
        const qty = op.quantity ?? 1;
        const priceSuffix = meta ? ` (₹${Math.round((meta.price_paise * qty) / 100)})` : "";
        if (op.op === "add") return `${qty}x ${label}${priceSuffix}`;
        if (op.op === "update") return `Update ${label} to ${qty}x${priceSuffix}`;
        return `Remove ${label}`;
      });
      return {
        id: row.id,
        tableSessionId: row.table_session_id,
        baseCartVersion: row.base_cart_version,
        operations: row.operations,
        summaryLines,
        expiresAt: new Date(row.expires_at).toISOString(),
        appliedAt: null,
      };
    });
  }

  async applyProposal(
    restaurantId: string,
    tableSessionId: string,
    input: ApplyCartProposalRequest
  ): Promise<TableCartDto> {
    const updated = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      await this.assertSessionNotAllergyHeld(client, tableSessionId);
      const propRes = await client.query<ProposalRow>(
        `SELECT id, restaurant_id, table_session_id, base_cart_version, operations,
                expires_at, applied_at, applied_cart_version
         FROM cart_proposals
         WHERE id = $1 AND table_session_id = $2
         FOR UPDATE`,
        [input.proposalId, tableSessionId]
      );
      const prop = propRes.rows[0];
      if (!prop) {
        throw new CartServiceError("PROPOSAL_NOT_FOUND", "Cart proposal not found.", 404);
      }

      // Single-use: re-applying an already-applied proposal returns current cart with no change.
      if (prop.applied_at !== null) {
        const currentCart = await this.lockOpenCart(client, tableSessionId);
        return this.loadCartDto(client, restaurantId, tableSessionId, currentCart);
      }

      if (new Date(prop.expires_at).getTime() <= Date.now()) {
        throw new CartServiceError("PROPOSAL_EXPIRED", "This proposal has expired.", 410);
      }

      const cart = await this.getOrCreateOpenCartForMutation(
        client,
        restaurantId,
        tableSessionId,
        Number(input.expectedVersion)
      );

      const itemIdsToCheck = prop.operations
        .filter((op) => op.op === "add" || op.op === "update")
        .map((op) => op.menuItemId);
      if (itemIdsToCheck.length > 0) {
        await this.menuService.assertItemsAvailable(client, restaurantId, itemIdsToCheck);
      }

      for (const op of prop.operations) {
        if (op.op === "add") {
          const qty = Number(op.quantity ?? 1);
          if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_ROW_QUANTITY) {
            throw new CartServiceError("INVALID_QUANTITY", "Invalid proposed quantity.", 400);
          }
          const notes = normalizeNotes(op.notes);
          const existing = await client.query<{ id: string; quantity: number }>(
            `SELECT id, quantity FROM shared_cart_items
             WHERE cart_id = $1 AND menu_item_id = $2 AND notes = $3`,
            [cart.id, op.menuItemId, notes]
          );
          if (existing.rows[0]) {
            const nextQty = existing.rows[0].quantity + qty;
            if (nextQty > MAX_CART_ROW_QUANTITY) {
              throw new CartServiceError("ROW_LIMIT_EXCEEDED", "Row quantity limit exceeded.", 400);
            }
            await client.query(
              `UPDATE shared_cart_items SET quantity = $2, updated_at = now() WHERE id = $1`,
              [existing.rows[0].id, nextQty]
            );
          } else {
            await client.query(
              `INSERT INTO shared_cart_items (restaurant_id, cart_id, menu_item_id, quantity, notes)
               VALUES ($1, $2, $3, $4, $5)`,
              [restaurantId, cart.id, op.menuItemId, qty, notes]
            );
          }
        } else if (op.op === "update" && op.cartItemId) {
          const qty = Number(op.quantity ?? 1);
          if (!Number.isInteger(qty) || qty < 1 || qty > MAX_CART_ROW_QUANTITY) {
            throw new CartServiceError("INVALID_QUANTITY", "Invalid proposed quantity.", 400);
          }
          await client.query(
            `UPDATE shared_cart_items SET quantity = $2, updated_at = now()
             WHERE id = $1 AND cart_id = $3`,
            [op.cartItemId, qty, cart.id]
          );
        } else if (op.op === "remove" && op.cartItemId) {
          await client.query(
            `DELETE FROM shared_cart_items WHERE id = $1 AND cart_id = $2`,
            [op.cartItemId, cart.id]
          );
        }
      }

      const totalRes = await client.query<{ total_qty: string | number }>(
        `SELECT COALESCE(SUM(quantity), 0)::int AS total_qty FROM shared_cart_items WHERE cart_id = $1`,
        [cart.id]
      );
      if (Number(totalRes.rows[0]?.total_qty ?? 0) > MAX_CART_TOTAL_ITEMS) {
        throw new CartServiceError(
          "CART_LIMIT_EXCEEDED",
          `Cart cannot exceed ${MAX_CART_TOTAL_ITEMS} total items.`,
          400
        );
      }

      const bumped = await this.bumpCartVersion(client, cart.id);
      await client.query(
        `UPDATE cart_proposals
         SET applied_at = now(), applied_cart_version = $2
         WHERE id = $1`,
        [prop.id, bumped.version]
      );

      return this.loadCartDto(client, restaurantId, tableSessionId, bumped);
    });

    if (this.events.onCartUpdated) {
      await this.events.onCartUpdated({
        restaurantId,
        tableSessionId,
        version: updated.version,
      });
    }
    return updated;
  }

  async submitCart(
    restaurantId: string,
    tableSessionId: string,
    input: SubmitCartRequest
  ): Promise<OrderDto> {
    if (this.isRecoveryActive && (await this.isRecoveryActive(restaurantId))) {
      throw new CartServiceError(
        "RECOVERY_MODE_ACTIVE",
        "Ordering is paused during Recovery mode. Staff are using manual slips.",
        503
      );
    }

    const idempotencyKey = input.idempotencyKey.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new CartServiceError(
        "INVALID_IDEMPOTENCY_KEY",
        "A valid idempotencyKey is required to submit an order.",
        400
      );
    }

    const allergyText = (input.allergyText ?? "").trim();
    const allergyHold = allergyText.length > 0;
    let newlyCreated = false;

    const order = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      // 1. Idempotency check: retry with the same key returns the existing order
      const existingOrderRes = await client.query<OrderRow>(
        `SELECT id, restaurant_id, table_session_id, cart_id, cart_version,
                status, allergy_hold, subtotal_paise, tax_paise, total_paise, created_at
         FROM orders
         WHERE table_session_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [tableSessionId, idempotencyKey]
      );
      if (existingOrderRes.rows[0]) {
        const existing = existingOrderRes.rows[0];
        const itemsRes = await client.query<OrderItemRow>(
          `SELECT id, menu_item_id, item_name_snapshot, unit_price_paise, quantity, notes, gst_rate_bps
           FROM order_items WHERE order_id = $1`,
          [existing.id]
        );
        return this.mapOrderDto(existing, itemsRes.rows);
      }

      // 2. Lock table_sessions row to check/propagate table-level allergy hold
      const sessRes = await client.query<{ allergy_hold: boolean }>(
        `SELECT allergy_hold FROM table_sessions WHERE id = $1 FOR UPDATE`,
        [tableSessionId]
      );
      const sessionHasAllergyHold = Boolean(sessRes.rows[0]?.allergy_hold);

      // 3. Lock open cart and check expectedVersion
      const cart = await this.lockOpenCart(client, tableSessionId);
      if (!cart) {
        const empty = await this.loadCartDto(client, restaurantId, tableSessionId, null);
        throw new CartVersionConflictError(empty);
      }
      if (cart.version !== Number(input.expectedVersion)) {
        const latest = await this.loadCartDto(client, restaurantId, tableSessionId, cart);
        throw new CartVersionConflictError(latest);
      }

      // 3. Load cart items and reject empty cart
      const cartItemsRes = await client.query<CartItemJoinedRow>(
        `SELECT ci.id, ci.menu_item_id, m.name_en, m.name_hi, m.name_bn,
                m.price_paise, ci.quantity, ci.notes, m.dietary_tag
         FROM shared_cart_items ci
         JOIN menu_items m
           ON m.restaurant_id = ci.restaurant_id AND m.id = ci.menu_item_id
         WHERE ci.cart_id = $1
         ORDER BY ci.created_at ASC, ci.id ASC`,
        [cart.id]
      );
      if (cartItemsRes.rows.length === 0) {
        throw new CartServiceError("EMPTY_CART", "Cannot submit an empty cart.", 400);
      }

      // 4. Verify availability with SELECT ... FOR SHARE inside this transaction
      const itemIds = cartItemsRes.rows.map((r) => r.menu_item_id);
      await this.menuService.assertItemsAvailable(client, restaurantId, itemIds);

      // 5. Server-side totals and bill-level GST rounding
      const gstRateBps = await this.getOutletGstRateBps(client);
      const subtotalPaise = cartItemsRes.rows.reduce(
        (sum, r) => sum + r.price_paise * r.quantity,
        0
      );
      const taxPaise = computeTaxPaise(subtotalPaise, gstRateBps);
      const totalPaise = subtotalPaise + taxPaise;
      const orderStatus: OrderStatus =
        allergyHold || sessionHasAllergyHold ? "Allergy check pending" : "Sent";
      const effectiveOrderAllergyHold = allergyHold || sessionHasAllergyHold;

      // 6. Insert order (uq_orders_cart_id guarantees 1 order per cart batch even across distinct keys)
      let orderRow: OrderRow;
      try {
        const orderIns = await client.query<OrderRow>(
          `INSERT INTO orders (
             restaurant_id, table_session_id, cart_id, cart_version,
             idempotency_key, status, allergy_hold,
             subtotal_paise, tax_paise, total_paise
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, restaurant_id, table_session_id, cart_id, cart_version,
                     status, allergy_hold, subtotal_paise, tax_paise, total_paise, created_at`,
          [
            restaurantId,
            tableSessionId,
            cart.id,
            cart.version,
            idempotencyKey,
            orderStatus,
            effectiveOrderAllergyHold,
            subtotalPaise,
            taxPaise,
            totalPaise,
          ]
        );
        orderRow = orderIns.rows[0];
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new CartServiceError(
            "CART_ALREADY_SUBMITTED",
            "This cart batch has already been submitted.",
            409
          );
        }
        throw err;
      }

      const createdItems: OrderItemRow[] = [];
      for (const r of cartItemsRes.rows) {
        const itemIns = await client.query<OrderItemRow>(
          `INSERT INTO order_items (
             restaurant_id, order_id, menu_item_id, item_name_snapshot,
             unit_price_paise, quantity, notes, gst_rate_bps
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, menu_item_id, item_name_snapshot, unit_price_paise, quantity, notes, gst_rate_bps`,
          [
            restaurantId,
            orderRow.id,
            r.menu_item_id,
            r.name_en,
            r.price_paise,
            r.quantity,
            r.notes || null,
            gstRateBps,
          ]
        );
        createdItems.push(itemIns.rows[0]);
      }

      if (allergyHold) {
        // Temporary allergy text belongs to the order only; never logged or sent to analytics.
        await client.query(
          `INSERT INTO allergy_declarations (restaurant_id, order_id, details_text)
           VALUES ($1, $2, $3)`,
          [restaurantId, orderRow.id, allergyText]
        );
        if (!sessionHasAllergyHold) {
          await client.query(
            `UPDATE table_sessions
             SET allergy_hold = true,
                 allergy_hold_set_at = now(),
                 allergy_hold_cleared_at = NULL,
                 allergy_hold_cleared_by = NULL
             WHERE id = $1`,
            [tableSessionId]
          );
        }
      }

      await client.query(
        `UPDATE shared_carts SET status = 'submitted', updated_at = now() WHERE id = $1`,
        [cart.id]
      );

      newlyCreated = true;
      return this.mapOrderDto(orderRow, createdItems);
    });

    if (newlyCreated && this.events.onOrderSubmitted) {
      await this.events.onOrderSubmitted({
        restaurantId,
        tableSessionId,
        orderId: order.id,
        status: order.status,
        allergyHold: order.allergyHold,
      });
    }

    return order;
  }

  private mapOrderDto(row: OrderRow, items: OrderItemRow[]): OrderDto {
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
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
}
