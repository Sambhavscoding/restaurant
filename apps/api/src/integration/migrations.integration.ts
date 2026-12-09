import test from "node:test";
import assert from "node:assert/strict";
import {
  applyMigrations,
  assertSafeTestDatabaseUrl,
  createAdminClient,
  resetTestDatabase,
} from "./test-db.js";

const EXPECTED_PUBLIC_TABLES = [
  "allergy_declarations",
  "audit_events",
  "bills",
  "cart_proposals",
  "loyalty_access_sessions",
  "loyalty_cards",
  "loyalty_otp_challenges",
  "marketing_consents",
  "menu_categories",
  "menu_items",
  "order_items",
  "orders",
  "outlets",
  "payment_attempts",
  "payment_webhook_events",
  "primary_diners",
  "recovery_order_checks",
  "recovery_states",
  "recovery_table_checks",
  "restaurants",
  "reward_redemptions",
  "service_requests",
  "shared_cart_items",
  "shared_carts",
  "staff_memberships",
  "staff_otp_challenges",
  "staff_sessions",
  "stamp_ledger_entries",
  "table_join_attempts",
  "table_sessions",
  "tables",
  "ws_tickets",
].sort();

test("safety guard rejects live Supabase hosts and non-test databases", () => {
  assert.throws(
    () =>
      assertSafeTestDatabaseUrl("postgresql://postgres:pw@db.abcdef.supabase.co:5432/postgres", {}),
    /live Supabase host/
  );
  assert.throws(
    () =>
      assertSafeTestDatabaseUrl(
        "postgresql://postgres:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres",
        {}
      ),
    /live Supabase host/
  );
  assert.throws(
    () =>
      assertSafeTestDatabaseUrl("postgresql://postgres:pw@my-live-host.example.com:5432/restaurant_test", {
        SUPABASE_DB_URL: "postgresql://user:pw@my-live-host.example.com:6543/postgres",
      }),
    /matches SUPABASE_DB_URL/
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl("postgresql://postgres:pw@127.0.0.1:5432/production_db", {}),
    /does not contain "test"/
  );
  assert.doesNotThrow(() =>
    assertSafeTestDatabaseUrl("postgresql://postgres:pw@127.0.0.1:5432/custom_db", {
      TEST_DB_MARKER: "true",
    })
  );
  assert.doesNotThrow(() =>
    assertSafeTestDatabaseUrl("postgresql://postgres:pw@127.0.0.1:5433/restaurant_test", {})
  );
});

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

test(
  "migrations 0001-0017 apply cleanly from scratch and match the 32-table schema",
  { skip: !TEST_DB_URL ? "TEST_DATABASE_URL not set" : false },
  async () => {
    const client = await createAdminClient(TEST_DB_URL!);
    try {
      await resetTestDatabase(client);
      const applied = await applyMigrations(client, { from: 1, upTo: 17 });
      assert.equal(applied.length, 17);

      const tablesRes = await client.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`
      );
      const actualTables = tablesRes.rows.map((r) => r.tablename);
      assert.equal(actualTables.length, 32);
      assert.deepEqual(actualTables, EXPECTED_PUBLIC_TABLES);

      for (const dropped of [
        "cart_members",
        "loyalty_card_offers",
        "ratings",
        "kitchen_tickets",
      ]) {
        assert.ok(!actualTables.includes(dropped), `${dropped} should not exist`);
      }

      const removedColsRes = await client.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'table_sessions' AND column_name IN ('failed_attempts', 'locked_until'))
             OR (table_name = 'outlets' AND column_name = 'table_count')
           )`
      );
      assert.equal(removedColsRes.rowCount, 0);
    } finally {
      await client.end();
    }
  }
);

test(
  "data-copying migrations 0015-0017 migrate loyalty_card_offers, ratings, and kitchen_tickets",
  { skip: !TEST_DB_URL ? "TEST_DATABASE_URL not set" : false },
  async () => {
    const client = await createAdminClient(TEST_DB_URL!);
    try {
      await resetTestDatabase(client);
      const preApplied = await applyMigrations(client, { from: 1, upTo: 14 });
      assert.equal(preApplied.length, 14);

      const restaurantId = "10000000-0000-4000-8000-000000000001";
      const outletId = "10000000-0000-4000-8000-000000000002";
      const tableId = "10000000-0000-4000-8000-000000000003";
      const dinerId = "10000000-0000-4000-8000-000000000004";
      const sessionId = "10000000-0000-4000-8000-000000000005";
      const billId = "10000000-0000-4000-8000-000000000006";
      const acceptedOrderId = "10000000-0000-4000-8000-000000000007";
      const cancelledWithTicketId = "10000000-0000-4000-8000-000000000008";
      const cancelledNoTicketId = "10000000-0000-4000-8000-000000000009";
      const expectedReadyAt = "2026-12-09T12:30:00.000Z";
      const ratedAt = "2026-12-09T12:45:00.000Z";

      await client.query(
        `INSERT INTO restaurants (id, slug, name) VALUES ($1, 'mig-test', 'Migration Bistro')`,
        [restaurantId]
      );
      await client.query(
        `INSERT INTO outlets (id, restaurant_id, name) VALUES ($1, $2, 'Main Outlet')`,
        [outletId, restaurantId]
      );
      await client.query(
        `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token)
         VALUES ($1, $2, $3, 'T1', 'qr-mig-t1')`,
        [tableId, restaurantId, outletId]
      );
      await client.query(
        `INSERT INTO primary_diners (id, restaurant_id, phone_hash, phone_last4)
         VALUES ($1, $2, 'hash-mig-1', '1234')`,
        [dinerId, restaurantId]
      );
      await client.query(
        `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id)
         VALUES ($1, $2, $3, '1234', $4)`,
        [sessionId, restaurantId, tableId, dinerId]
      );
      await client.query(
        `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
         VALUES ($1, $2, $3, 'paid', 10000, 500, 10500)`,
        [billId, restaurantId, sessionId]
      );

      // Old-shape loyalty_card_offers & ratings rows
      await client.query(
        `INSERT INTO loyalty_card_offers (restaurant_id, primary_diner_id, bill_id, outcome)
         VALUES ($1, $2, $3, 'accepted')`,
        [restaurantId, dinerId, billId]
      );
      await client.query(
        `INSERT INTO ratings (restaurant_id, bill_id, score, private_feedback, created_at)
         VALUES ($1, $2, 5, 'Great biryani', $3)`,
        [restaurantId, billId, ratedAt]
      );

      // Old-shape orders & kitchen_tickets rows
      await client.query(
        `INSERT INTO orders (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise, idempotency_key)
         VALUES
           ($1, $4, $5, 'Accepted', 5000, 250, 5250, 'k1'),
           ($2, $4, $5, 'Cancelled', 5000, 250, 5250, 'k2'),
           ($3, $4, $5, 'Cancelled', 5000, 250, 5250, 'k3')`,
        [acceptedOrderId, cancelledWithTicketId, cancelledNoTicketId, restaurantId, sessionId]
      );
      await client.query(
        `INSERT INTO kitchen_tickets (restaurant_id, order_id, expected_ready_at, cancel_acknowledged_at, is_updated)
         VALUES
           ($1, $2, $4, NULL, true),
           ($1, $3, NULL, NULL, false)`,
        [restaurantId, acceptedOrderId, cancelledWithTicketId, expectedReadyAt]
      );

      // Apply 0015-0017
      const postApplied = await applyMigrations(client, { from: 15, upTo: 17 });
      assert.equal(postApplied.length, 3);

      const billRes = await client.query<{
        loyalty_offer_outcome: string;
        rating_score: number;
        private_feedback: string;
        rated_at: Date;
      }>(
        `SELECT loyalty_offer_outcome, rating_score, private_feedback, rated_at
         FROM bills WHERE id = $1`,
        [billId]
      );
      assert.equal(billRes.rows[0]?.loyalty_offer_outcome, "accepted");
      assert.equal(billRes.rows[0]?.rating_score, 5);
      assert.equal(billRes.rows[0]?.private_feedback, "Great biryani");
      assert.equal(billRes.rows[0]?.rated_at.toISOString(), ratedAt);

      const ordersRes = await client.query<{
        id: string;
        expected_ready_at: Date | null;
        cancel_acknowledged_at: Date | null;
        is_updated: boolean;
      }>(
        `SELECT id, expected_ready_at, cancel_acknowledged_at, is_updated
         FROM orders WHERE id = ANY($1::uuid[])`,
        [[acceptedOrderId, cancelledWithTicketId, cancelledNoTicketId]]
      );
      const byId = new Map(ordersRes.rows.map((r) => [r.id, r]));

      assert.equal(byId.get(acceptedOrderId)?.expected_ready_at?.toISOString(), expectedReadyAt);
      assert.equal(byId.get(acceptedOrderId)?.is_updated, true);
      assert.equal(byId.get(acceptedOrderId)?.cancel_acknowledged_at, null);

      // Cancelled order WITH a kitchen_tickets row stays unacknowledged (NULL)
      assert.equal(byId.get(cancelledWithTicketId)?.cancel_acknowledged_at, null);

      // Cancelled order WITHOUT a kitchen_tickets row gets cancel_acknowledged_at backfilled
      assert.ok(byId.get(cancelledNoTicketId)?.cancel_acknowledged_at !== null);
    } finally {
      await client.end();
    }
  }
);
