import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ItemsUnavailableError, MenuService } from "../menu/menu.service.js";
import {
  CartServiceError,
  CartsService,
  CartVersionConflictError,
  computeTaxPaise,
} from "./carts.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "50000000-0000-4000-8000-000000000001";
const STAFF_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ITEM_1 = "44444444-4444-4444-8444-000000000001";
const ITEM_2 = "44444444-4444-4444-8444-000000000002";

function createCartMockPool() {
  let gstRateBps = 500; // 5% prototype default
  const menuItems = [
    {
      id: ITEM_1,
      restaurant_id: REST_ID,
      name_en: "Paneer Tikka",
      name_hi: null,
      name_bn: null,
      price_paise: 34000,
      dietary_tag: "veg" as const,
      is_active: true,
      is_available: true,
    },
    {
      id: ITEM_2,
      restaurant_id: REST_ID,
      name_en: "Butter Naan",
      name_hi: null,
      name_bn: null,
      price_paise: 6000,
      dietary_tag: "veg" as const,
      is_active: true,
      is_available: true,
    },
  ];

  const carts: Array<{
    id: string;
    restaurant_id: string;
    table_session_id: string;
    version: number;
    status: "open" | "submitted";
    updated_at: Date;
  }> = [];

  const cartItems: Array<{
    id: string;
    restaurant_id: string;
    cart_id: string;
    menu_item_id: string;
    quantity: number;
    notes: string;
    created_at: Date;
    updated_at: Date;
  }> = [];

  const proposals: Array<{
    id: string;
    restaurant_id: string;
    table_session_id: string;
    base_cart_version: number;
    operations: unknown[];
    expires_at: Date;
    applied_at: Date | null;
    applied_cart_version: number | null;
  }> = [];

  const orders: Array<{
    id: string;
    restaurant_id: string;
    table_session_id: string;
    cart_id: string;
    cart_version: number;
    idempotency_key: string;
    status: string;
    allergy_hold: boolean;
    subtotal_paise: number;
    tax_paise: number;
    total_paise: number;
    created_at: Date;
  }> = [];

  const orderItems: Array<{
    id: string;
    order_id: string;
    menu_item_id: string;
    item_name_snapshot: string;
    unit_price_paise: number;
    quantity: number;
    notes: string | null;
    gst_rate_bps: number;
  }> = [];

  const allergyDeclarations: Array<{ order_id: string; details_text: string }> = [];
  const audits: Array<{ action: string }> = [];
  let seq = 1;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("SELECT gst_rate_bps FROM outlets")) {
        return { rows: [{ gst_rate_bps: gstRateBps }] };
      }
      if (sql.includes("FROM shared_carts") && sql.includes("status = 'open'")) {
        const c = carts.find((x) => x.table_session_id === params?.[0] && x.status === "open");
        return { rows: c ? [{ ...c }] : [] };
      }
      if (sql.includes("INSERT INTO shared_carts")) {
        const sid = String(params?.[1]);
        if (carts.some((x) => x.table_session_id === sid && x.status === "open")) {
          const err = new Error("uq_shared_carts_open_session") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
        const c = {
          id: `c0000000-0000-4000-8000-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          table_session_id: sid,
          version: 1,
          status: "open" as const,
          updated_at: new Date(),
        };
        carts.push(c);
        return { rows: [{ ...c }] };
      }
      if (sql.includes("UPDATE shared_carts") && sql.includes("SET version = version + 1")) {
        const c = carts.find((x) => x.id === params?.[0]);
        if (!c) return { rows: [] };
        c.version += 1;
        c.updated_at = new Date();
        return { rows: [{ ...c }] };
      }
      if (sql.includes("UPDATE shared_carts SET status = 'submitted'")) {
        const c = carts.find((x) => x.id === params?.[0]);
        if (c) c.status = "submitted";
        return { rows: [] };
      }
      if (sql.includes("FROM menu_items") && sql.includes("FOR SHARE")) {
        const restId = String(params?.[0]);
        const ids = (params?.[1] as string[]) ?? [];
        return {
          rows: menuItems
            .filter((m) => m.restaurant_id === restId && ids.includes(m.id))
            .map((m) => ({ id: m.id, is_active: m.is_active, is_available: m.is_available })),
        };
      }
      if (sql.includes("COALESCE(SUM(quantity), 0)")) {
        const sum = cartItems
          .filter((i) => i.cart_id === params?.[0])
          .reduce((acc, i) => acc + i.quantity, 0);
        return { rows: [{ total_qty: sum }] };
      }
      if (sql.includes("FROM shared_cart_items ci")) {
        return {
          rows: cartItems
            .filter((i) => i.cart_id === params?.[0])
            .map((i) => {
              const m = menuItems.find((x) => x.id === i.menu_item_id)!;
              return {
                id: i.id,
                menu_item_id: i.menu_item_id,
                name_en: m.name_en,
                name_hi: m.name_hi,
                name_bn: m.name_bn,
                price_paise: m.price_paise,
                quantity: i.quantity,
                notes: i.notes,
                dietary_tag: m.dietary_tag,
              };
            }),
        };
      }
      if (sql.includes("FROM shared_cart_items") && sql.includes("menu_item_id = $2 AND notes = $3")) {
        const found = cartItems.find(
          (i) => i.cart_id === params?.[0] && i.menu_item_id === params?.[1] && i.notes === params?.[2]
        );
        return { rows: found ? [{ id: found.id, quantity: found.quantity }] : [] };
      }
      if (sql.includes("FROM shared_cart_items") && sql.includes("WHERE id = $1 AND cart_id = $2")) {
        const found = cartItems.find((i) => i.id === params?.[0] && i.cart_id === params?.[1]);
        return { rows: found ? [{ ...found }] : [] };
      }
      if (sql.includes("INSERT INTO shared_cart_items")) {
        const row = {
          id: `ci000000-0000-4000-8000-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          cart_id: String(params?.[1]),
          menu_item_id: String(params?.[2]),
          quantity: Number(params?.[3]),
          notes: String(params?.[4] ?? ""),
          created_at: new Date(),
          updated_at: new Date(),
        };
        cartItems.push(row);
        return { rows: [{ ...row }] };
      }
      if (sql.includes("UPDATE shared_cart_items SET quantity")) {
        const row = cartItems.find((i) => i.id === params?.[0]);
        if (row) {
          row.quantity = Number(params?.[1]);
          if (params?.[2] !== undefined) row.notes = String(params?.[2]);
        }
        return { rows: [] };
      }
      if (sql.includes("DELETE FROM shared_cart_items WHERE id = $1")) {
        const idx = cartItems.findIndex((i) => i.id === params?.[0] && i.cart_id === params?.[1]);
        if (idx === -1) return { rows: [] };
        const [removed] = cartItems.splice(idx, 1);
        return { rows: [{ id: removed.id }] };
      }
      if (sql.includes("INSERT INTO cart_proposals")) {
        const p = {
          id: `p0000000-0000-4000-8000-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          table_session_id: String(params?.[1]),
          base_cart_version: Number(params?.[2]),
          operations: JSON.parse(String(params?.[3])),
          expires_at: params?.[4] as Date,
          applied_at: null,
          applied_cart_version: null,
        };
        proposals.push(p);
        return { rows: [{ ...p }] };
      }
      if (sql.includes("FROM cart_proposals") && sql.includes("FOR UPDATE")) {
        const p = proposals.find((x) => x.id === params?.[0] && x.table_session_id === params?.[1]);
        return { rows: p ? [{ ...p }] : [] };
      }
      if (sql.includes("UPDATE cart_proposals") && sql.includes("SET applied_at = now()")) {
        const p = proposals.find((x) => x.id === params?.[0]);
        if (p) {
          p.applied_at = new Date();
          p.applied_cart_version = Number(params?.[1]);
        }
        return { rows: [] };
      }
      if (sql.includes("FROM orders") && sql.includes("idempotency_key = $2")) {
        const o = orders.find(
          (x) => x.table_session_id === params?.[0] && x.idempotency_key === params?.[1]
        );
        return { rows: o ? [{ ...o }] : [] };
      }
      if (sql.includes("FROM order_items WHERE order_id = $1")) {
        return { rows: orderItems.filter((oi) => oi.order_id === params?.[0]) };
      }
      if (sql.includes("INSERT INTO orders")) {
        const cartId = String(params?.[2]);
        const idemKey = String(params?.[4]);
        if (orders.some((o) => o.cart_id === cartId || o.idempotency_key === idemKey)) {
          const err = new Error("uq_orders_cart_id") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
        const o = {
          id: `o0000000-0000-4000-8000-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          table_session_id: String(params?.[1]),
          cart_id: cartId,
          cart_version: Number(params?.[3]),
          idempotency_key: idemKey,
          status: String(params?.[5]),
          allergy_hold: Boolean(params?.[6]),
          subtotal_paise: Number(params?.[7]),
          tax_paise: Number(params?.[8]),
          total_paise: Number(params?.[9]),
          created_at: new Date(),
        };
        orders.push(o);
        return { rows: [{ ...o }] };
      }
      if (sql.includes("INSERT INTO order_items")) {
        const oi = {
          id: `oi000000-0000-4000-8000-00000000000${seq++}`,
          order_id: String(params?.[1]),
          menu_item_id: String(params?.[2]),
          item_name_snapshot: String(params?.[3]),
          unit_price_paise: Number(params?.[4]),
          quantity: Number(params?.[5]),
          notes: (params?.[6] as string | null) ?? null,
          gst_rate_bps: Number(params?.[7]),
        };
        orderItems.push(oi);
        return { rows: [{ ...oi }] };
      }
      if (sql.includes("INSERT INTO allergy_declarations")) {
        allergyDeclarations.push({
          order_id: String(params?.[1]),
          details_text: String(params?.[2]),
        });
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO audit_events")) {
        const match = sql.match(/'([a-z_]+\.[a-z_]+)'/);
        audits.push({ action: match ? match[1] : "unknown" });
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    menuItems,
    carts,
    orders,
    allergyDeclarations,
    audits,
    setGstRateBps: (bps: number) => {
      gstRateBps = bps;
    },
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("CartsService enforces expectedVersion (409), configurable GST, double-submit protection, and add-on batching", async () => {
  const mock = createCartMockPool();
  const menuService = new MenuService(mock.pool as never);
  const events: string[] = [];
  const service = new CartsService(mock.pool as never, menuService, {
    onOrderSubmitted: (e) => {
      events.push(`submitted:${e.orderId}:${e.status}`);
    },
  });

  // 1. Add item on version 0 -> creates open cart at version 2
  const c1 = await service.addItem(REST_ID, SESSION_ID, {
    menuItemId: ITEM_1,
    quantity: 2,
    notes: "no onion",
    expectedVersion: 0,
  });
  assert.equal(c1.version, 2);
  assert.equal(c1.subtotalPaise, 68000);
  assert.equal(c1.estimatedTaxPaise, computeTaxPaise(68000, 500));

  // 2. Stale expectedVersion (0 instead of 2) -> 409 CART_VERSION_CONFLICT with latestCart
  await assert.rejects(
    () =>
      service.addItem(REST_ID, SESSION_ID, {
        menuItemId: ITEM_2,
        quantity: 1,
        expectedVersion: 0,
      }),
    (err: unknown) =>
      err instanceof CartVersionConflictError &&
      err.message === "The cart changed. Review it and try again." &&
      err.latestCart.version === 2
  );

  // 3. Waiter/admin edits item & logs audit
  const c2 = await service.updateItem(
    REST_ID,
    SESSION_ID,
    c1.items[0].id,
    { quantity: 3, expectedVersion: 2 },
    { staffActorId: STAFF_ID, allowTotalOverride: true }
  );
  assert.equal(c2.version, 3);
  assert.ok(mock.audits.some((a) => a.action === "cart_item.staff_updated"));

  // 4. Configurable 0% GST (composition scheme)
  mock.setGstRateBps(0);
  const order = await service.submitCart(REST_ID, SESSION_ID, {
    expectedVersion: 3,
    idempotencyKey: "idem-1",
  });
  assert.equal(order.status, "Sent");
  assert.equal(order.taxPaise, 0);
  assert.equal(order.totalPaise, 34000 * 3);
  assert.equal(events.length, 1);

  // 5. Retry with same idempotencyKey returns the exact same order without duplicate
  const retryOrder = await service.submitCart(REST_ID, SESSION_ID, {
    expectedVersion: 3,
    idempotencyKey: "idem-1",
  });
  assert.equal(retryOrder.id, order.id);
  assert.equal(mock.orders.length, 1);

  // 6. Add-on after submit starts a fresh open cart at version 0 -> 2
  const addOnCart = await service.addItem(REST_ID, SESSION_ID, {
    menuItemId: ITEM_2,
    quantity: 2,
    expectedVersion: 0,
  });
  assert.notEqual(addOnCart.id, c1.id);
  assert.equal(addOnCart.version, 2);
});

test("CartsService handles unavailable items at submit, single-use proposals, and restored allergy-held order", async () => {
  const mock = createCartMockPool();
  const menuService = new MenuService(mock.pool as never);
  const service = new CartsService(mock.pool as never, menuService);

  // 1. Server-stored proposal: create & apply once (re-apply is single-use no-op)
  const prop = await service.createProposal(REST_ID, SESSION_ID, {
    baseCartVersion: 0,
    operations: [{ op: "add", menuItemId: ITEM_1, quantity: 1 }],
  });
  const afterApply = await service.applyProposal(REST_ID, SESSION_ID, {
    proposalId: prop.id,
    expectedVersion: 0,
  });
  assert.equal(afterApply.items.length, 1);
  const reApplied = await service.applyProposal(REST_ID, SESSION_ID, {
    proposalId: prop.id,
    expectedVersion: afterApply.version,
  });
  assert.equal(reApplied.version, afterApply.version);

  // 2. Item marked sold out before submit -> ItemsUnavailableError blocks submit
  mock.menuItems[0].is_available = false;
  await assert.rejects(
    () =>
      service.submitCart(REST_ID, SESSION_ID, {
        expectedVersion: afterApply.version,
        idempotencyKey: "idem-sold-out",
      }),
    (err: unknown) => err instanceof ItemsUnavailableError && err.failedItemIds.includes(ITEM_1)
  );
  assert.equal(mock.orders.length, 0);

  // 3. Restore availability and submit with allergy declaration -> held out of kitchen (Allergy check pending)
  mock.menuItems[0].is_available = true;
  const allergyOrder = await service.submitCart(REST_ID, SESSION_ID, {
    expectedVersion: afterApply.version,
    idempotencyKey: "idem-allergy",
    allergyText: "Severe peanut allergy",
  });
  assert.equal(allergyOrder.status, "Allergy check pending");
  assert.equal(allergyOrder.allergyHold, true);
  assert.equal(mock.allergyDeclarations.length, 1);
  assert.equal(mock.orders[0].status, "Allergy check pending");
});

test("cart_members is deprecated and never queried or written in apps/api/src", () => {
  const apiSrcDir = path.resolve(process.cwd(), "src");
  const files: string[] = [];
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts") &&
        !entry.name.endsWith(".integration.ts")
      ) {
        files.push(full);
      }
    }
  }
  walk(apiSrcDir);

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    assert.equal(
      content.includes("cart_members"),
      false,
      `Deprecated table cart_members must not be referenced in ${file}`
    );
  }
});
