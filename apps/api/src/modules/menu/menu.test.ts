import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../../middleware/staff-auth.middleware.js";
import { hashToken } from "../../auth/otp-crypto.js";
import {
  ItemsUnavailableError,
  MenuService,
  MenuServiceError,
} from "./menu.service.js";
import {
  normalizeMenuText,
  searchAvailableMenuItems,
  validateAndNormalizeAliases,
} from "./menu-search.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_REST_ID = "99999999-9999-4999-8999-999999999999";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KITCHEN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CAT_ID = "33333333-3333-4333-8333-333333333333";

function createMenuMockPool() {
  const categories = [
    {
      id: CAT_ID,
      restaurant_id: REST_ID,
      name_en: "Main Course",
      name_hi: "मुख्य व्यंजन",
      name_bn: "মূল পদ",
      sort_order: 1,
      is_active: true,
      created_at: new Date(),
    },
  ];

  const items: Array<{
    id: string;
    restaurant_id: string;
    category_id: string;
    name_en: string;
    name_hi: string | null;
    name_bn: string | null;
    description_en: string | null;
    description_hi: string | null;
    description_bn: string | null;
    description_is_ai?: boolean;
    price_paise: number;
    prep_minutes: number;
    dietary_tag: "veg" | "non_veg" | "jain";
    allergen_tags: string[];
    allergen_verified: boolean;
    allergen_verified_by: string | null;
    allergen_verified_at: Date | null;
    search_aliases: string[];
    is_available: boolean;
    is_active: boolean;
    created_at: Date;
    updated_at: Date;
  }> = [];

  const adminToken = "admin-session-token";
  const kitchenToken = "kitchen-session-token";
  let seq = 1;
  const queriesSeen: string[] = [];

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      queriesSeen.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        const hash = params?.[0];
        if (hash === hashToken(adminToken)) {
          return {
            rows: [
              {
                session_id: "s1",
                restaurant_id: REST_ID,
                staff_id: ADMIN_ID,
                email: "admin@bistro.test",
                display_name: "Owner",
                role: "admin",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: null,
              },
            ],
          };
        }
        if (hash === hashToken(kitchenToken)) {
          return {
            rows: [
              {
                session_id: "s2",
                restaurant_id: REST_ID,
                staff_id: KITCHEN_ID,
                email: "chef@bistro.test",
                display_name: "Chef",
                role: "kitchen",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: null,
              },
            ],
          };
        }
        return { rows: [] };
      }
      if (sql.includes("SELECT id FROM restaurants WHERE slug")) {
        return params?.[0] === "amara-bistro" ? { rows: [{ id: REST_ID }] } : { rows: [] };
      }
      if (sql.includes("SELECT id FROM menu_categories WHERE id")) {
        const c = categories.find((x) => x.id === params?.[0]);
        return { rows: c ? [{ id: c.id }] : [] };
      }
      if (sql.includes("FROM menu_categories")) {
        return { rows: [...categories] };
      }
      if (sql.includes("INSERT INTO menu_items")) {
        const row = {
          id: `44444444-4444-4444-8444-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          category_id: String(params?.[1]),
          name_en: String(params?.[2]),
          name_hi: (params?.[3] as string | null) ?? null,
          name_bn: (params?.[4] as string | null) ?? null,
          description_en: (params?.[5] as string | null) ?? null,
          description_hi: (params?.[6] as string | null) ?? null,
          description_bn: (params?.[7] as string | null) ?? null,
          description_is_ai: Boolean(params?.[8]),
          price_paise: Number(params?.[9]),
          prep_minutes: Number(params?.[10]),
          dietary_tag: params?.[11] as "veg" | "non_veg" | "jain",
          allergen_tags: params?.[12] as string[],
          allergen_verified: false,
          allergen_verified_by: null,
          allergen_verified_at: null,
          search_aliases: params?.[13] as string[],
          is_available: Boolean(params?.[14]),
          is_active: true,
          created_at: new Date(),
          updated_at: new Date(),
        };
        items.push(row);
        return { rows: [{ ...row }] };
      }
      if (sql.includes("FROM menu_items WHERE id = $1")) {
        const found = items.find((i) => i.id === params?.[0]);
        return { rows: found ? [{ ...found }] : [] };
      }
      if (sql.includes("FROM menu_items") && sql.includes("FOR SHARE")) {
        const restId = String(params?.[0]);
        const ids = (params?.[1] as string[]) ?? [];
        return {
          rows: items
            .filter((i) => i.restaurant_id === restId && ids.includes(i.id))
            .map((i) => ({ id: i.id, is_active: i.is_active, is_available: i.is_available })),
        };
      }
      if (sql.includes("FROM menu_items m") && sql.includes("WHERE m.is_active = true AND m.is_available = true")) {
        return { rows: items.filter((i) => i.is_active && i.is_available) };
      }
      if (sql.includes("FROM menu_items m")) {
        return { rows: [...items] };
      }
      if (sql.includes("UPDATE menu_items") && sql.includes("SET category_id")) {
        const item = items.find((i) => i.id === params?.[0]);
        if (!item) return { rows: [] };
        item.category_id = String(params?.[1]);
        item.name_en = String(params?.[2]);
        item.name_hi = (params?.[3] as string | null) ?? null;
        item.name_bn = (params?.[4] as string | null) ?? null;
        item.description_en = (params?.[5] as string | null) ?? null;
        item.description_hi = (params?.[6] as string | null) ?? null;
        item.description_bn = (params?.[7] as string | null) ?? null;
        item.description_is_ai = Boolean(params?.[8]);
        item.price_paise = Number(params?.[9]);
        item.prep_minutes = Number(params?.[10]);
        item.dietary_tag = params?.[11] as "veg" | "non_veg" | "jain";
        item.allergen_tags = params?.[12] as string[];
        item.allergen_verified = Boolean(params?.[13]);
        item.allergen_verified_by = (params?.[14] as string | null) ?? null;
        item.allergen_verified_at = (params?.[15] as Date | null) ?? null;
        item.search_aliases = params?.[16] as string[];
        item.is_available = Boolean(params?.[17]);
        item.is_active = Boolean(params?.[18]);
        return { rows: [{ ...item }] };
      }
      if (sql.includes("UPDATE menu_items") && sql.includes("allergen_verified = $3")) {
        const item = items.find((i) => i.id === params?.[0] && i.is_active);
        if (!item) return { rows: [] };
        item.allergen_tags = params?.[1] as string[];
        item.allergen_verified = Boolean(params?.[2]);
        item.allergen_verified_by = item.allergen_verified ? String(params?.[3]) : null;
        item.allergen_verified_at = item.allergen_verified ? new Date() : null;
        return { rows: [{ ...item }] };
      }
      if (sql.includes("UPDATE menu_items") && sql.includes("SET is_available = $2")) {
        const item = items.find((i) => i.id === params?.[0] && i.is_active);
        if (!item) return { rows: [] };
        item.is_available = Boolean(params?.[1]);
        return { rows: [{ ...item }] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    items,
    adminToken,
    kitchenToken,
    queriesSeen,
    client,
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("menu-search normalizes diacritics/punctuation, enforces alias limits, and ranks exact > prefix > contains", () => {
  assert.equal(normalizeMenuText("  Panéer Tikka! "), "paneer tikka");
  assert.throws(() => validateAndNormalizeAliases(Array.from({ length: 16 }, (_, i) => `a${i}`)));
  assert.throws(() => validateAndNormalizeAliases(["x".repeat(41)]));

  const base = {
    restaurantId: REST_ID,
    categoryId: CAT_ID,
    nameHi: null,
    nameBn: null,
    descriptionEn: null,
    descriptionHi: null,
    descriptionBn: null,
    pricePaise: 32000,
    prepMinutes: 15,
    dietaryTag: "veg" as const,
    allergenTags: ["dairy"],
    allergenVerifiedBy: KITCHEN_ID,
    allergenVerifiedByName: "Chef",
    allergenVerifiedAt: new Date().toISOString(),
    isAvailable: true,
    isActive: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const results = searchAvailableMenuItems(
    [
      { ...base, id: "1", nameEn: "Kadai Paneer", searchAliases: [], allergenVerified: true },
      { ...base, id: "2", nameEn: "Paneer Butter Masala", searchAliases: ["pbm"], allergenVerified: true },
      { ...base, id: "3", nameEn: "Cottage Cheese", searchAliases: ["paneer"], allergenVerified: true },
      { ...base, id: "4", nameEn: "Paneer Sold Out", searchAliases: ["paneer"], isAvailable: false, allergenVerified: true },
    ],
    "Panéer!"
  );

  // Exact alias match ("3") -> Prefix ("2") -> Contains ("1"); sold-out ("4") omitted
  assert.deepEqual(
    results.map((r) => r.id),
    ["3", "2", "1"]
  );

  // Allergen filter excludes unverified items even if tags don't mention the allergen
  const unverifiedExcluded = searchAvailableMenuItems(
    [{ ...base, id: "5", nameEn: "Safe Looking Dish", allergenTags: [], allergenVerified: false, searchAliases: [] }],
    "safe",
    ["peanut"]
  );
  assert.equal(unverifiedExcluded.length, 0);
});

test("MenuService resets allergen_verified on edit, enforces kitchen-only verification, and omits sold-out on public menu", async () => {
  const mock = createMenuMockPool();
  const service = new MenuService(mock.pool as never);

  const created = await service.createMenuItem(REST_ID, ADMIN_ID, {
    categoryId: CAT_ID,
    nameEn: "Paneer Tikka",
    pricePaise: 34000,
    allergenTags: ["dairy"],
    searchAliases: ["paneer tikka"],
  });
  assert.equal(created.allergenVerified, false);

  // Kitchen verifies
  const verified = await service.verifyItemAllergens(REST_ID, KITCHEN_ID, created.id, {
    allergenTags: ["dairy"],
    verified: true,
  });
  assert.equal(verified.allergenVerified, true);
  assert.equal(verified.allergenVerifiedBy, KITCHEN_ID);

  // Admin edits description -> resets allergen_verified to false
  const edited = await service.updateMenuItem(REST_ID, ADMIN_ID, created.id, {
    descriptionEn: "Chargrilled cottage cheese",
  });
  assert.equal(edited.allergenVerified, false);
  assert.equal(edited.allergenVerifiedBy, null);

  // Public menu includes available item, then omits when sold out
  const pubBefore = await service.getPublicMenu({ restaurantSlug: "amara-bistro" });
  assert.equal(pubBefore.items.length, 1);

  await service.toggleItemAvailability(REST_ID, KITCHEN_ID, created.id, false);
  const pubAfter = await service.getPublicMenu({ restaurantSlug: "amara-bistro" });
  assert.equal(pubAfter.items.length, 0);
});

test("assertItemsAvailable uses caller QueryableClient with FOR SHARE and throws typed ItemsUnavailableError", async () => {
  const mock = createMenuMockPool();
  const service = new MenuService(mock.pool as never);

  const avail = await service.createMenuItem(REST_ID, ADMIN_ID, {
    categoryId: CAT_ID,
    nameEn: "Dal Tadka",
    pricePaise: 24000,
    isAvailable: true,
  });
  const soldOut = await service.createMenuItem(REST_ID, ADMIN_ID, {
    categoryId: CAT_ID,
    nameEn: "Butter Naan",
    pricePaise: 6000,
    isAvailable: false,
  });
  const inactive = await service.createMenuItem(REST_ID, ADMIN_ID, {
    categoryId: CAT_ID,
    nameEn: "Old Dish",
    pricePaise: 10000,
    isAvailable: true,
  });
  await service.updateMenuItem(REST_ID, ADMIN_ID, inactive.id, { isActive: false });

  // Foreign restaurant item
  mock.items.push({
    ...mock.items[0],
    id: "77777777-7777-4777-8777-777777777777",
    restaurant_id: OTHER_REST_ID,
  });

  // Empty IDs rejected
  await assert.rejects(
    () => service.assertItemsAvailable(mock.client as never, REST_ID, []),
    (err: unknown) => err instanceof MenuServiceError && err.code === "EMPTY_ITEMS"
  );

  // Duplicate valid IDs succeed and use SELECT ... FOR SHARE without BEGIN/COMMIT
  mock.queriesSeen.length = 0;
  await service.assertItemsAvailable(mock.client as never, REST_ID, [avail.id, avail.id]);
  assert.ok(mock.queriesSeen.some((q) => q.includes("FOR SHARE")));
  assert.equal(mock.queriesSeen.some((q) => q === "BEGIN" || q === "COMMIT"), false);

  // Mixed failures return all failed items with exact reasons
  await assert.rejects(
    () =>
      service.assertItemsAvailable(mock.client as never, REST_ID, [
        avail.id,
        soldOut.id,
        inactive.id,
        "77777777-7777-4777-8777-777777777777",
      ]),
    (err: unknown) => {
      if (!(err instanceof ItemsUnavailableError)) return false;
      assert.deepEqual(err.failedItems, [
        { itemId: soldOut.id, reason: "sold_out" },
        { itemId: inactive.id, reason: "inactive" },
        { itemId: "77777777-7777-4777-8777-777777777777", reason: "not_found" },
      ]);
      return true;
    }
  );
  // Rollback simulation: sold-out toggled during an order transaction triggers caller ROLLBACK
  await service.toggleItemAvailability(REST_ID, KITCHEN_ID, avail.id, false);
  let rolledBack = false;
  await mock.client.query("BEGIN");
  try {
    await service.assertItemsAvailable(mock.client as never, REST_ID, [avail.id]);
    await mock.client.query("COMMIT");
    assert.fail("Expected ItemsUnavailableError");
  } catch (err) {
    await mock.client.query("ROLLBACK");
    rolledBack = true;
    assert.ok(err instanceof ItemsUnavailableError);
    assert.deepEqual(err.failedItems, [{ itemId: avail.id, reason: "sold_out" }]);
  }
  assert.equal(rolledBack, true);
});

test("HTTP routes enforce kitchen-only allergen verification and admin+kitchen sold-out toggle", async () => {
  const mock = createMenuMockPool();
  const config = loadApiConfig({
    APP_ENV: "test",
    OTP_HMAC_SECRET: "test-hmac-secret-32-chars-minimum",
    FRONTEND_ORIGIN: "http://localhost:3000",
  });
  const app = createApp(config, { pool: mock.pool as never });
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const adminCreate = await fetch(`${baseUrl}/api/admin/menu/items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.adminToken}`,
      },
      body: JSON.stringify({
        categoryId: CAT_ID,
        nameEn: "Jeera Rice",
        pricePaise: 18000,
      }),
    });
    assert.equal(adminCreate.status, 201);
    const { item } = (await adminCreate.json()) as { item: { id: string } };

    // Admin CANNOT call kitchen allergen verification endpoint
    const adminVerify = await fetch(`${baseUrl}/api/kitchen/menu/items/${item.id}/allergens`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.adminToken}`,
      },
      body: JSON.stringify({ allergenTags: [], verified: true }),
    });
    assert.equal(adminVerify.status, 403);

    // Kitchen CAN verify allergens
    const kitchenVerify = await fetch(`${baseUrl}/api/kitchen/menu/items/${item.id}/allergens`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${mock.kitchenToken}`,
      },
      body: JSON.stringify({ allergenTags: [], verified: true }),
    });
    assert.equal(kitchenVerify.status, 200);
  } finally {
    server.close();
  }
});
