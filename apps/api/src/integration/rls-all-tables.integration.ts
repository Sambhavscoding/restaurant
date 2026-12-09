import test from "node:test";
import assert from "node:assert/strict";
import { withTenantTransaction } from "../db/tenant-context.js";
import {
  applyMigrations,
  createAdminClient,
  createAppApiUserPool,
  resetTestDatabase,
} from "./test-db.js";

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

const ALL_TENANT_TABLES = [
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
  "otp_challenges",
  "table_join_attempts",
  "shared_cart_items",
  "cart_proposals",
  "ws_tickets",
  "loyalty_access_sessions",
  "recovery_states",
  "recovery_order_checks",
  "recovery_table_checks",
] as const;

async function seedTenantData(
  admin: Awaited<ReturnType<typeof createAdminClient>>,
  tenantId: string,
  suffix: string
): Promise<{
  outletId: string;
  tableId: string;
  sessionId: string;
  orderId: string;
  billId: string;
}> {
  const outletId = `${tenantId.slice(0, 24)}000000000001`;
  const staffId = `${tenantId.slice(0, 24)}000000000002`;
  const staffSessionId = `${tenantId.slice(0, 24)}000000000003`;
  const tableId = `${tenantId.slice(0, 24)}000000000004`;
  const dinerId = `${tenantId.slice(0, 24)}000000000005`;
  const sessionId = `${tenantId.slice(0, 24)}000000000006`;
  const catId = `${tenantId.slice(0, 24)}000000000007`;
  const itemId = `${tenantId.slice(0, 24)}000000000008`;
  const cartId = `${tenantId.slice(0, 24)}000000000009`;
  const orderId = `${tenantId.slice(0, 24)}00000000000a`;
  const billId = `${tenantId.slice(0, 24)}00000000000b`;
  const paymentAttemptId = `${tenantId.slice(0, 24)}00000000000c`;
  const cardId = `${tenantId.slice(0, 24)}00000000000d`;
  const recoveryId = `${tenantId.slice(0, 24)}00000000000e`;

  await admin.query(`INSERT INTO restaurants (id, slug, name) VALUES ($1, $2, $3)`, [
    tenantId,
    `slug-${suffix}`,
    `Restaurant ${suffix}`,
  ]);
  await admin.query(`INSERT INTO outlets (id, restaurant_id, name) VALUES ($1, $2, $3)`, [
    outletId,
    tenantId,
    `Outlet ${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO staff_memberships (id, restaurant_id, email, display_name, role)
     VALUES ($1, $2, $3, $4, 'admin')`,
    [staffId, tenantId, `admin-${suffix}@example.com`, `Admin ${suffix}`]
  );
  await admin.query(
    `INSERT INTO staff_sessions (id, restaurant_id, staff_id, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
    [staffSessionId, tenantId, staffId, `staff-tok-${suffix}`]
  );
  await admin.query(
    `INSERT INTO otp_challenges (
       restaurant_id, purpose, staff_id, email_normalized, code_hmac, expires_at, ip_hash, device_hash
     )
     VALUES ($1, 'staff_login', $2, $3, $4, now() + interval '10 minutes', $5, $6)`,
    [tenantId, staffId, `otp-${suffix}@example.com`, `otp-hash-${suffix}`, `ip-${suffix}`, `dev-${suffix}`]
  );
  await admin.query(
    `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token)
     VALUES ($1, $2, $3, 'T1', $4)`,
    [tableId, tenantId, outletId, `qr-${suffix}`]
  );
  await admin.query(
    `INSERT INTO primary_diners (id, restaurant_id, phone_hash, phone_last4)
     VALUES ($1, $2, $3, '9999')`,
    [dinerId, tenantId, `phone-hash-${suffix}`]
  );
  await admin.query(
    `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id)
     VALUES ($1, $2, $3, '1234', $4)`,
    [sessionId, tenantId, tableId, dinerId]
  );
  await admin.query(
    `INSERT INTO table_join_attempts (restaurant_id, table_id, table_session_id, device_hash, ip_hash, succeeded)
     VALUES ($1, $2, $3, $4, $5, true)`,
    [tenantId, tableId, sessionId, `dev-${suffix}`, `ip-${suffix}`]
  );
  await admin.query(
    `INSERT INTO menu_categories (id, restaurant_id, outlet_id, name)
     VALUES ($1, $2, $3, 'Mains')`,
    [catId, tenantId, outletId]
  );
  await admin.query(
    `INSERT INTO menu_items (id, restaurant_id, category_id, name, price_paise)
     VALUES ($1, $2, $3, 'Paneer', 25000)`,
    [itemId, tenantId, catId]
  );
  await admin.query(
    `INSERT INTO shared_carts (id, restaurant_id, table_session_id)
     VALUES ($1, $2, $3)`,
    [cartId, tenantId, sessionId]
  );
  await admin.query(
    `INSERT INTO shared_cart_items (restaurant_id, cart_id, menu_item_id, quantity, created_by_device_hash)
     VALUES ($1, $2, $3, 1, $4)`,
    [tenantId, cartId, itemId, `dev-${suffix}`]
  );
  await admin.query(
    `INSERT INTO cart_proposals (restaurant_id, cart_id, table_session_id, proposer_device_hash, action, menu_item_id, quantity)
     VALUES ($1, $2, $3, $4, 'add', $5, 1)`,
    [tenantId, cartId, sessionId, `dev-${suffix}`, itemId]
  );
  await admin.query(
    `INSERT INTO orders (
       id, restaurant_id, table_session_id, cart_id, status,
       subtotal_paise, tax_paise, total_paise, idempotency_key,
       expected_ready_at, is_updated
     )
     VALUES ($1, $2, $3, $4, 'Accepted', 25000, 1250, 26250, $5, now() + interval '10 minutes', false)`,
    [orderId, tenantId, sessionId, cartId, `idem-${suffix}`]
  );
  await admin.query(
    `INSERT INTO order_items (restaurant_id, order_id, menu_item_id, item_name_snapshot, unit_price_paise, quantity)
     VALUES ($1, $2, $3, 'Paneer', 25000, 1)`,
    [tenantId, orderId, itemId]
  );
  await admin.query(
    `INSERT INTO allergy_declarations (restaurant_id, table_session_id, order_id, details, expires_at)
     VALUES ($1, $2, $3, 'No nuts', now() + interval '4 hours')`,
    [tenantId, sessionId, orderId]
  );
  await admin.query(
    `INSERT INTO service_requests (restaurant_id, table_session_id, table_id, type)
     VALUES ($1, $2, $3, 'water')`,
    [tenantId, sessionId, tableId]
  );
  await admin.query(
    `INSERT INTO bills (
       id, restaurant_id, table_session_id, status,
       subtotal_paise, tax_paise, total_paise,
       loyalty_offer_outcome, rating_score, private_feedback, rated_at
     )
     VALUES ($1, $2, $3, 'paid', 25000, 1250, 26250, 'accepted', 5, 'Tasty', now())`,
    [billId, tenantId, sessionId]
  );
  await admin.query(
    `INSERT INTO payment_attempts (id, restaurant_id, bill_id, provider, amount_paise)
     VALUES ($1, $2, $3, 'test_simulator', 26250)`,
    [paymentAttemptId, tenantId, billId]
  );
  await admin.query(
    `INSERT INTO payment_webhook_events (restaurant_id, provider, provider_event_id, payload)
     VALUES ($1, 'test_simulator', $2, '{}'::jsonb)`,
    [tenantId, `evt-${suffix}`]
  );
  await admin.query(
    `INSERT INTO loyalty_cards (id, restaurant_id, primary_diner_id, stamp_count)
     VALUES ($1, $2, $3, 1)`,
    [cardId, tenantId, dinerId]
  );
  await admin.query(
    `INSERT INTO stamp_ledger_entries (restaurant_id, loyalty_card_id, primary_diner_id, bill_id)
     VALUES ($1, $2, $3, $4)`,
    [tenantId, cardId, dinerId, billId]
  );
  await admin.query(
    `INSERT INTO reward_redemptions (restaurant_id, loyalty_card_id, bill_id, reward_tier, discount_paise)
     VALUES ($1, $2, $3, 'tier_3_stamps', 5000)`,
    [tenantId, cardId, billId]
  );
  await admin.query(
    `INSERT INTO marketing_consents (restaurant_id, primary_diner_id, opted_in)
     VALUES ($1, $2, true)`,
    [tenantId, dinerId]
  );
  await admin.query(
    `INSERT INTO audit_events (restaurant_id, actor_type, action)
     VALUES ($1, 'staff', 'test.seed')`,
    [tenantId]
  );
  await admin.query(
    `INSERT INTO ws_tickets (restaurant_id, token_hash, actor_type, role, expires_at)
     VALUES ($1, $2, 'guest', 'guest', now() + interval '1 minute')`,
    [tenantId, `ws-${suffix}`]
  );
  await admin.query(
    `INSERT INTO otp_challenges (
       restaurant_id, purpose, primary_diner_id, email_normalized, code_hmac, expires_at, ip_hash, device_hash
     )
     VALUES ($1, 'loyalty_access', $2, $3, $4, now() + interval '10 minutes', $5, $6)`,
    [tenantId, dinerId, `loy-${suffix}@example.com`, `loy-otp-${suffix}`, `ip-${suffix}`, `dev-${suffix}`]
  );
  await admin.query(
    `INSERT INTO loyalty_access_sessions (restaurant_id, primary_diner_id, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '1 hour')`,
    [tenantId, dinerId, `loy-sess-${suffix}`]
  );
  await admin.query(
    `INSERT INTO recovery_states (id, restaurant_id, status, reason)
     VALUES ($1, $2, 'inactive', 'normal')`,
    [recoveryId, tenantId]
  );
  await admin.query(
    `INSERT INTO recovery_order_checks (restaurant_id, recovery_state_id, order_id, status)
     VALUES ($1, $2, $3, 'pending')`,
    [tenantId, recoveryId, orderId]
  );
  await admin.query(
    `INSERT INTO recovery_table_checks (restaurant_id, recovery_state_id, table_id, status)
     VALUES ($1, $2, $3, 'pending')`,
    [tenantId, recoveryId, tableId]
  );

  return { outletId, tableId, sessionId, orderId, billId };
}

test(
  "app_api_user (NOBYPASSRLS) denies cross-restaurant reads and writes on all 31 tenant tables",
  { skip: !TEST_DB_URL ? "TEST_DATABASE_URL not set" : false },
  async () => {
    const admin = await createAdminClient(TEST_DB_URL!);
    let tenantBIds: Awaited<ReturnType<typeof seedTenantData>>;
    let tenantAIds: Awaited<ReturnType<typeof seedTenantData>>;

    try {
      await resetTestDatabase(admin);
      await applyMigrations(admin, { from: 1, upTo: 18 });
      tenantAIds = await seedTenantData(admin, TENANT_A, "a");
      tenantBIds = await seedTenantData(admin, TENANT_B, "b");
    } finally {
      await admin.end();
    }

    const apiPool = await createAppApiUserPool(TEST_DB_URL!);
    try {
      await withTenantTransaction(apiPool, TENANT_A, async (client) => {
        // 1. Cross-tenant SELECT returns 0 rows on all 32 tenant tables
        for (const table of ALL_TENANT_TABLES) {
          const col = table === "restaurants" ? "id" : "restaurant_id";
          const res = await client.query(
            `SELECT id FROM ${table} WHERE ${col} = $1`,
            [TENANT_B]
          );
          assert.equal(res.rowCount, 0, `Expected 0 cross-tenant rows on ${table}`);
        }

        // 2. Cross-tenant INSERT is denied by RLS WITH CHECK (42501)
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO outlets (restaurant_id, name) VALUES ($1, 'Hack Outlet')`,
              [TENANT_B]
            ),
          { code: "42501" }
        );
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO bills (restaurant_id, table_session_id, subtotal_paise, tax_paise, total_paise, loyalty_offer_outcome, rating_score)
               VALUES ($1, $2, 100, 5, 105, 'accepted', 5)`,
              [TENANT_B, tenantBIds.sessionId]
            ),
          { code: "42501" }
        );
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO orders (restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise, idempotency_key, expected_ready_at, is_updated)
               VALUES ($1, $2, 'Accepted', 100, 5, 105, 'hack-idem', now(), true)`,
              [TENANT_B, tenantBIds.sessionId]
            ),
          { code: "42501" }
        );

        // 3. Cross-tenant UPDATE and DELETE affect 0 rows (including new columns on bills & orders)
        const updBill = await client.query(
          `UPDATE bills SET loyalty_offer_outcome = 'declined', rating_score = 1 WHERE id = $1`,
          [tenantBIds.billId]
        );
        assert.equal(updBill.rowCount, 0);

        const updOrder = await client.query(
          `UPDATE orders SET is_updated = true, cancel_acknowledged_at = now() WHERE id = $1`,
          [tenantBIds.orderId]
        );
        assert.equal(updOrder.rowCount, 0);

        const delOrder = await client.query(`DELETE FROM orders WHERE id = $1`, [
          tenantBIds.orderId,
        ]);
        assert.equal(delOrder.rowCount, 0);

        // 4. Same-tenant SELECT & UPDATE on bills & orders succeed
        const ownBill = await client.query<{ loyalty_offer_outcome: string; rating_score: number }>(
          `SELECT loyalty_offer_outcome, rating_score FROM bills WHERE id = $1`,
          [tenantAIds.billId]
        );
        assert.equal(ownBill.rows[0]?.loyalty_offer_outcome, "accepted");
        assert.equal(ownBill.rows[0]?.rating_score, 5);

        const updOwnOrder = await client.query(
          `UPDATE orders SET is_updated = true WHERE id = $1`,
          [tenantAIds.orderId]
        );
        assert.equal(updOwnOrder.rowCount, 1);
      });
    } finally {
      await apiPool.end();
    }
  }
);
