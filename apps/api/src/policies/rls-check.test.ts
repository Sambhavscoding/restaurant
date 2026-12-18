import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertTenantOwnership,
  assertValidRestaurantId,
  TenantScopeError,
} from "./tenant-policy.js";
import { withTenantTransaction } from "../db/tenant-context.js";
import { createDbPool } from "../db/pool.js";
import { loadApiConfig } from "../config/env.js";
import {
  applyMigrations,
  assertSafeTestDatabaseUrl,
  createAdminClient,
  createAppApiUserPool,
  resetTestDatabase,
} from "../integration/test-db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../../../../supabase/migrations");

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

test("assertValidRestaurantId accepts UUIDs and rejects empty or malformed values", () => {
  assert.equal(assertValidRestaurantId(TENANT_A), TENANT_A);
  assert.throws(() => assertValidRestaurantId(""), TenantScopeError);
  assert.throws(() => assertValidRestaurantId("not-a-uuid"), TenantScopeError);
});

test("assertTenantOwnership denies cross-restaurant access", () => {
  assert.doesNotThrow(() => assertTenantOwnership(TENANT_A, TENANT_A));
  assert.throws(() => assertTenantOwnership(TENANT_A, TENANT_B), TenantScopeError);
});

test("createDbPool requires SUPABASE_DB_URL", () => {
  const cfg = loadApiConfig({ NODE_ENV: "test" });
  assert.throws(() => createDbPool(cfg), /SUPABASE_DB_URL is required/);
});

test("withTenantTransaction sets transaction-local app.current_restaurant_id and commits", async () => {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  let released = false;

  const mockPool = {
    connect: async () =>
      ({
        query: async (sql: string, params?: unknown[]) => {
          queries.push({ sql, params });
          return { rows: [], rowCount: 0 };
        },
        release: () => {
          released = true;
        },
      }) as never,
  };

  const result = await withTenantTransaction(mockPool, TENANT_A, async (client) => {
    await client.query("SELECT 1");
    return "ok";
  });

  assert.equal(result, "ok");
  assert.equal(released, true);
  assert.equal(queries[0]?.sql, "BEGIN");
  assert.equal(
    queries[1]?.sql,
    "SELECT set_config('app.current_restaurant_id', $1, true)"
  );
  assert.deepEqual(queries[1]?.params, [TENANT_A]);
  assert.equal(queries[2]?.sql, "SELECT 1");
  assert.equal(queries[3]?.sql, "COMMIT");
});

test("withTenantTransaction rolls back on error and releases client", async () => {
  const queries: string[] = [];
  let released = false;

  const mockPool = {
    connect: async () =>
      ({
        query: async (sql: string) => {
          queries.push(sql);
          return { rows: [], rowCount: 0 };
        },
        release: () => {
          released = true;
        },
      }) as never,
  };

  await assert.rejects(
    () =>
      withTenantTransaction(mockPool, TENANT_A, async () => {
        throw new Error("boom");
      }),
    /boom/
  );

  assert.equal(released, true);
  assert.equal(queries[0], "BEGIN");
  assert.equal(queries[2], "ROLLBACK");
});

test("migrations enforce FORCE ROW LEVEL SECURITY and tenant_isolation on all domain tables", async () => {
  const m1 = await fs.readFile(path.join(MIGRATIONS_DIR, "0001_tenant_foundation.sql"), "utf8");
  const m2 = await fs.readFile(path.join(MIGRATIONS_DIR, "0002_core_domain_tables.sql"), "utf8");
  const m12 = await fs.readFile(path.join(MIGRATIONS_DIR, "0012_drop_cart_members.sql"), "utf8");
  const m15 = await fs.readFile(
    path.join(MIGRATIONS_DIR, "0015_move_loyalty_offers_to_bills.sql"),
    "utf8"
  );
  const m16 = await fs.readFile(
    path.join(MIGRATIONS_DIR, "0016_move_ratings_to_bills.sql"),
    "utf8"
  );
  const m17 = await fs.readFile(
    path.join(MIGRATIONS_DIR, "0017_move_kitchen_tickets_to_orders.sql"),
    "utf8"
  );

  assert.match(m1, /NOBYPASSRLS/);
  assert.match(m1, /ENABLE ROW LEVEL SECURITY/);
  assert.match(m1, /FORCE ROW LEVEL SECURITY/);
  assert.match(m2, /FORCE ROW LEVEL SECURITY/);
  assert.match(m2, /REVOKE UPDATE, DELETE ON audit_events FROM app_api_user/);

  const requiredTables = [
    "restaurants",
    "outlets",
    "staff_memberships",
    "staff_sessions",
    "tables",
    "table_sessions",
    "menu_categories",
    "menu_items",
    "primary_diners",
    "shared_carts",
    "orders",
    "order_items",
    "allergy_declarations",
    "service_requests",
    "bills",
    "payment_attempts",
    "payment_webhook_events",
    "loyalty_cards",
    "stamp_ledger_entries",
    "reward_redemptions",
    "marketing_consents",
    "audit_events",
  ];

  const combined = `${m1}\n${m2}`;
  for (const tbl of requiredTables) {
    assert.ok(
      combined.includes(`CREATE TABLE IF NOT EXISTS ${tbl}`),
      `Missing table definition: ${tbl}`
    );
  }
  assert.match(m12, /DROP TABLE IF EXISTS cart_members/);
  assert.match(m15, /DROP TABLE IF EXISTS loyalty_card_offers/);
  assert.match(m16, /DROP TABLE IF EXISTS ratings/);
  assert.match(m17, /DROP TABLE IF EXISTS kitchen_tickets/);
});

test("migration files have unique consecutive 4-digit numeric prefixes starting at 0001", async () => {
  const entries = (await fs.readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  assert.ok(entries.length > 0, "Expected at least one migration file");

  const seenPrefixes = new Map<number, string>();
  for (let i = 0; i < entries.length; i++) {
    const file = entries[i]!;
    const match = /^(\d{4})_/.exec(file);
    assert.ok(match, `Migration filename "${file}" must start with a 4-digit numeric prefix`);
    const num = Number(match[1]);
    const existing = seenPrefixes.get(num);
    assert.equal(
      existing,
      undefined,
      `Duplicate migration prefix ${match[1]}: "${existing}" and "${file}"`
    );
    seenPrefixes.set(num, file);
    assert.equal(
      num,
      i + 1,
      `Non-consecutive migration prefix in "${file}": expected ${String(i + 1).padStart(4, "0")}, got ${match[1]}`
    );
  }
});

test(
  "live PostgreSQL RLS check denies cross-restaurant reads and writes",
  { skip: !process.env.TEST_DATABASE_URL ? "TEST_DATABASE_URL not set" : false },
  async () => {
    const safeUrl = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    const admin = await createAdminClient(safeUrl);
    try {
      const tableCheck = await admin.query<{ exists: string | null }>(
        `SELECT to_regclass('public.outlets')::text AS exists`
      );
      if (!tableCheck.rows[0]?.exists) {
        await resetTestDatabase(admin);
        await applyMigrations(admin);
      }
      await admin.query(
        `INSERT INTO restaurants (id, slug, name)
         VALUES ($1, 'rls-live-a', 'RLS Live A'), ($2, 'rls-live-b', 'RLS Live B')
         ON CONFLICT (id) DO NOTHING`,
        [TENANT_A, TENANT_B]
      );
      await admin.query(
        `INSERT INTO outlets (id, restaurant_id, name)
         VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', $1, 'Outlet B')
         ON CONFLICT (id) DO NOTHING`,
        [TENANT_B]
      );
    } finally {
      await admin.end();
    }

    const pool = await createAppApiUserPool(safeUrl);
    try {
      await withTenantTransaction(pool, TENANT_A, async (client) => {
        const res = await client.query<{ id: string }>(
          "SELECT id FROM outlets WHERE restaurant_id = $1",
          [TENANT_B]
        );
        assert.equal(res.rowCount, 0);

        await assert.rejects(
          () =>
            client.query(
              "INSERT INTO outlets (restaurant_id, name) VALUES ($1, 'Cross Tenant Write')",
              [TENANT_B]
            ),
          { code: "42501" }
        );
      });
    } finally {
      await pool.end();
    }
  }
);
