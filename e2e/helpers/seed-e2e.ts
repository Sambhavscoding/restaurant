import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { assertSafeE2eEnvironment } from "./guards.js";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "supabase/migrations");

export const E2E_FIXTURE = {
  restaurantId: "e2e00000-0000-4000-8000-000000000001",
  restaurantSlug: "demo-bistro-e2e",
  restaurantName: "Demo Bistro",
  outletId: "e2e00000-0000-4000-8000-000000000002",
  staff: {
    admin: {
      id: "e2e00000-0000-4000-8000-000000000011",
      email: "admin@demo-bistro.test",
      displayName: "E2E Admin",
      role: "admin" as const,
    },
    waiter: {
      id: "e2e00000-0000-4000-8000-000000000012",
      email: "waiter@demo-bistro.test",
      displayName: "E2E Waiter",
      role: "waiter" as const,
    },
    kitchen: {
      id: "e2e00000-0000-4000-8000-000000000013",
      email: "kitchen@demo-bistro.test",
      displayName: "E2E Kitchen",
      role: "kitchen" as const,
    },
  },
  tables: {
    t1: {
      id: "e2e00000-0000-4000-8000-000000000021",
      tableNumber: "T1",
      qrToken: "e2e-qr-t1",
      sessionId: "e2e00000-0000-4000-8000-000000000031",
      joinCode: "4829",
    },
    t2: {
      id: "e2e00000-0000-4000-8000-000000000022",
      tableNumber: "T2",
      qrToken: "e2e-qr-t2",
      sessionId: "e2e00000-0000-4000-8000-000000000032",
      joinCode: "5193",
    },
    t3: {
      id: "e2e00000-0000-4000-8000-000000000023",
      tableNumber: "T3",
      qrToken: "e2e-qr-t3",
    },
  },
  categories: {
    biryani: "e2e00000-0000-4000-8000-000000000041",
    sides: "e2e00000-0000-4000-8000-000000000042",
  },
};

export async function createE2eAdminClient(): Promise<pg.Client> {
  const safeUrl = assertSafeE2eEnvironment();
  const client = new pg.Client({ connectionString: safeUrl, ssl: false });
  await client.connect();
  return client;
}

export async function resetAndSeedE2eDatabase(): Promise<void> {
  // Fresh random actor/session IDs per spec run prevent in-memory per-actor rate limits
  // (e.g. MAX_WS_TICKETS_PER_ACTOR_PER_MIN) from carrying over across sequential specs.
  const runTag = crypto.randomBytes(4).toString("hex");
  E2E_FIXTURE.staff.admin.id = crypto.randomUUID();
  E2E_FIXTURE.staff.waiter.id = crypto.randomUUID();
  E2E_FIXTURE.staff.kitchen.id = crypto.randomUUID();
  E2E_FIXTURE.staff.admin.email = `admin-${runTag}@demo-bistro.test`;
  E2E_FIXTURE.staff.waiter.email = `waiter-${runTag}@demo-bistro.test`;
  E2E_FIXTURE.staff.kitchen.email = `kitchen-${runTag}@demo-bistro.test`;
  E2E_FIXTURE.tables.t1.sessionId = crypto.randomUUID();
  E2E_FIXTURE.tables.t2.sessionId = crypto.randomUUID();

  const admin = await createE2eAdminClient();

  try {
    await admin.query(`
      DROP SCHEMA IF EXISTS app CASCADE;
      DROP SCHEMA IF EXISTS public CASCADE;
      CREATE SCHEMA public;
      GRANT ALL ON SCHEMA public TO postgres;
      GRANT ALL ON SCHEMA public TO public;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          CREATE ROLE authenticated NOLOGIN;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
          CREATE ROLE service_role NOLOGIN;
        END IF;
      END
      $$;
    `);

    const entries = await fs.readdir(MIGRATIONS_DIR);
    const sqlFiles = entries.filter((f) => f.endsWith(".sql")).sort();
    for (const file of sqlFiles) {
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await admin.query(sql);
    }

    await admin.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_api_login') THEN
          CREATE ROLE test_api_login LOGIN PASSWORD 'test_api_login_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        ELSE
          ALTER ROLE test_api_login WITH LOGIN PASSWORD 'test_api_login_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
        END IF;
      END
      $$;
      GRANT app_api_user TO test_api_login;
    `);

    await admin.query(
      `INSERT INTO restaurants (id, slug, name, ai_chat_enabled, timezone)
       VALUES ($1, $2, $3, true, 'Asia/Kolkata')`,
      [E2E_FIXTURE.restaurantId, E2E_FIXTURE.restaurantSlug, E2E_FIXTURE.restaurantName]
    );

    await admin.query(
      `INSERT INTO outlets (id, restaurant_id, name, gst_rate_bps)
       VALUES ($1, $2, 'Main', 500)`,
      [E2E_FIXTURE.outletId, E2E_FIXTURE.restaurantId]
    );

    for (const s of Object.values(E2E_FIXTURE.staff)) {
      await admin.query(
        `INSERT INTO staff_memberships (id, restaurant_id, role, display_name, email, is_active)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [s.id, E2E_FIXTURE.restaurantId, s.role, s.displayName, s.email]
      );
    }

    await admin.query(
      `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, status, assigned_waiter_id)
       VALUES
         ($1, $4, $5, 'T1', $6, 'Occupied', $7),
         ($2, $4, $5, 'T2', $8, 'Occupied', $7),
         ($3, $4, $5, 'T3', $9, 'Empty', $7)`,
      [
        E2E_FIXTURE.tables.t1.id,
        E2E_FIXTURE.tables.t2.id,
        E2E_FIXTURE.tables.t3.id,
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.outletId,
        E2E_FIXTURE.tables.t1.qrToken,
        E2E_FIXTURE.staff.waiter.id,
        E2E_FIXTURE.tables.t2.qrToken,
        E2E_FIXTURE.tables.t3.qrToken,
      ]
    );

    await admin.query(
      `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, status)
       VALUES
         ($1, $3, $4, $5, 'active'),
         ($2, $3, $6, $7, 'active')`,
      [
        E2E_FIXTURE.tables.t1.sessionId,
        E2E_FIXTURE.tables.t2.sessionId,
        E2E_FIXTURE.restaurantId,
        E2E_FIXTURE.tables.t1.id,
        E2E_FIXTURE.tables.t1.joinCode,
        E2E_FIXTURE.tables.t2.id,
        E2E_FIXTURE.tables.t2.joinCode,
      ]
    );

    await admin.query(
      `INSERT INTO menu_categories (id, restaurant_id, name_en, name_hi, name_bn, sort_order)
       VALUES
         ($1, $3, 'Biryani', 'बिरयानी', 'বিরিয়ানি', 1),
         ($2, $3, 'Side Dishes', 'साइड डिश', 'সাইড ডিশ', 2)`,
      [E2E_FIXTURE.categories.biryani, E2E_FIXTURE.categories.sides, E2E_FIXTURE.restaurantId]
    );

    const menuSeed: Array<{
      id: string;
      cat: string;
      nameEn: string;
      nameHi: string | null;
      nameBn: string | null;
      descEn: string | null;
      descIsAi: boolean;
      pricePaise: number;
      dietaryTag: "veg" | "non_veg";
      allergenTags?: string[];
      allergenVerified?: boolean;
      isAvailable: boolean;
      aliases: string[];
    }> = [
      {
        id: "e2e00000-0000-4000-8000-000000000101",
        cat: E2E_FIXTURE.categories.biryani,
        nameEn: "Mutton Biryani (Full)",
        nameHi: "मटन बिरयानी (फुल)",
        nameBn: "মাটন বিরিয়ানি (ফুল)",
        descEn: "Aromatic rice dish prepared with mutton.",
        descIsAi: true,
        pricePaise: 16000,
        dietaryTag: "non_veg",
        allergenTags: ["dairy"],
        allergenVerified: false,
        isAvailable: true,
        aliases: ["mutton biryani"],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000102",
        cat: E2E_FIXTURE.categories.biryani,
        nameEn: "Mutton Biryani (Half)",
        nameHi: "मटन बिरयानी (हाफ)",
        nameBn: "মাটন বিরিয়ানি (হাফ)",
        descEn: "Aromatic rice dish prepared with mutton.",
        descIsAi: true,
        pricePaise: 11000,
        dietaryTag: "non_veg",
        isAvailable: true,
        aliases: ["mutton biryani half"],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000103",
        cat: E2E_FIXTURE.categories.sides,
        nameEn: "Mutton Kasha (2Pc.)",
        nameHi: "मटन कशा (2 पीस)",
        nameBn: "মাটন কষা (২ পিস)",
        descEn: "Slow-cooked mutton side dish.",
        descIsAi: true,
        pricePaise: 13000,
        dietaryTag: "non_veg",
        allergenTags: ["mustard"],
        allergenVerified: true,
        isAvailable: true,
        aliases: ["mutton kosha"],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000104",
        cat: E2E_FIXTURE.categories.sides,
        nameEn: "Mutton Kasha (4Pc.)",
        nameHi: "मटन कशा (4 पीस)",
        nameBn: "মাটন কষা (৪ পিস)",
        descEn: "Slow-cooked mutton side dish.",
        descIsAi: true,
        pricePaise: 24000,
        dietaryTag: "non_veg",
        isAvailable: true,
        aliases: ["mutton kosha"],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000105",
        cat: E2E_FIXTURE.categories.sides,
        nameEn: "Chicken Begum Bahar (4Pc.)",
        nameHi: null,
        nameBn: null,
        descEn: "Side dish with chicken or mutton.",
        descIsAi: true,
        pricePaise: 15000,
        dietaryTag: "non_veg",
        isAvailable: true,
        aliases: [],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000106",
        cat: E2E_FIXTURE.categories.sides,
        nameEn: "Chicken Bharta (Half)",
        nameHi: null,
        nameBn: null,
        descEn: "Side dish with chicken or mutton.",
        descIsAi: true,
        pricePaise: 9000,
        dietaryTag: "non_veg",
        isAvailable: true,
        aliases: [],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000107",
        cat: E2E_FIXTURE.categories.sides,
        nameEn: "Chicken Kasha (2Pc.)",
        nameHi: null,
        nameBn: null,
        descEn: "Side dish with chicken or mutton.",
        descIsAi: true,
        pricePaise: 12000,
        dietaryTag: "non_veg",
        isAvailable: true,
        aliases: [],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000108",
        cat: E2E_FIXTURE.categories.sides,
        nameEn: "Mutton Rezala",
        nameHi: null,
        nameBn: null,
        descEn: "Sold out mutton curry.",
        descIsAi: false,
        pricePaise: 22000,
        dietaryTag: "non_veg",
        isAvailable: false,
        aliases: [],
      },
      {
        id: "e2e00000-0000-4000-8000-000000000109",
        cat: E2E_FIXTURE.categories.biryani,
        nameEn: "Aloo Biryani",
        nameHi: "आलू बिरयानी",
        nameBn: "আলু বিরিয়ানি",
        descEn: "Fragrant rice with spiced potatoes.",
        descIsAi: false,
        pricePaise: 7000,
        dietaryTag: "veg",
        allergenTags: [],
        allergenVerified: true,
        isAvailable: true,
        aliases: ["veg biryani"],
      },
    ];

    for (const item of menuSeed) {
      await admin.query(
        `INSERT INTO menu_items (
           id, restaurant_id, category_id, name_en, name_hi, name_bn,
           description_en, description_is_ai, price_paise, prep_minutes,
           dietary_tag, allergen_tags, allergen_verified, is_available, is_active, search_aliases
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 15, $10, $11, $12, $13, true, $14)`,
        [
          item.id,
          E2E_FIXTURE.restaurantId,
          item.cat,
          item.nameEn,
          item.nameHi,
          item.nameBn,
          item.descEn,
          item.descIsAi,
          item.pricePaise,
          item.dietaryTag,
          item.allergenTags ?? [],
          item.allergenVerified ?? false,
          item.isAvailable,
          item.aliases,
        ]
      );
    }
  } finally {
    await admin.end();
  }
}
