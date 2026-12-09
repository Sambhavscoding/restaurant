import test from "node:test";
import assert from "node:assert/strict";
import { withTenantTransaction } from "../db/tenant-context.js";
import { GuestJoinError, GuestJoinService } from "../modules/guest-sessions/guest-join.service.js";
import { hashOpaqueToken } from "../modules/guest-sessions/guest-crypto.js";
import { MenuService, ItemsUnavailableError } from "../modules/menu/menu.service.js";
import { CartsService } from "../modules/carts/carts.service.js";
import { WsTicketsService } from "../modules/ws-tickets/ws-tickets.service.js";
import { KitchenService } from "../modules/kitchen/kitchen.service.js";
import { LoyaltyService, LoyaltyServiceError } from "../modules/loyalty/loyalty.service.js";
import type { EmailSender } from "../auth/email-sender.js";
import {
  applyMigrations,
  createAdminClient,
  createAppApiUserPool,
  resetTestDatabase,
} from "./test-db.js";

const TEST_DB_URL = process.env.TEST_DATABASE_URL;

const RESTAURANT_ID = "33333333-3333-4333-8333-333333333333";
const OUTLET_ID = "33333333-3333-4333-8333-333333333334";
const TABLE_1_ID = "33333333-3333-4333-8333-333333333335";
const TABLE_2_ID = "33333333-3333-4333-8333-333333333336";
const TABLE_3_ID = "33333333-3333-4333-8333-333333333337";
const CATEGORY_ID = "33333333-3333-4333-8333-333333333338";
const ITEM_1_ID = "33333333-3333-4333-8333-333333333339";
const ITEM_2_ID = "33333333-3333-4333-8333-33333333333a";

const NOOP_EMAIL_SENDER: EmailSender = {
  async sendStaffOtpEmail() {},
};

test(
  "real PostgreSQL end-to-end scenarios",
  { skip: !TEST_DB_URL ? "TEST_DATABASE_URL not set" : false },
  async (t) => {
    const admin = await createAdminClient(TEST_DB_URL!);
    try {
      await resetTestDatabase(admin);
      await applyMigrations(admin, { from: 1, upTo: 17 });

      await admin.query(
        `INSERT INTO restaurants (id, slug, name) VALUES ($1, 'scenario-bistro', 'Scenario Bistro')`,
        [RESTAURANT_ID]
      );
      await admin.query(
        `INSERT INTO outlets (id, restaurant_id, name, gst_rate_bps) VALUES ($1, $2, 'Main', 500)`,
        [OUTLET_ID, RESTAURANT_ID]
      );
      await admin.query(
        `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, status)
         VALUES
           ($1, $4, $5, 'T1', 'qr-t1', 'occupied'),
           ($2, $4, $5, 'T2', 'qr-t2', 'occupied'),
           ($3, $4, $5, 'T3', 'qr-t3', 'occupied')`,
        [TABLE_1_ID, TABLE_2_ID, TABLE_3_ID, RESTAURANT_ID, OUTLET_ID]
      );
      await admin.query(
        `INSERT INTO menu_categories (id, restaurant_id, outlet_id, name) VALUES ($1, $2, $3, 'Starters')`,
        [CATEGORY_ID, RESTAURANT_ID, OUTLET_ID]
      );
      await admin.query(
        `INSERT INTO menu_items (id, restaurant_id, category_id, name, price_paise, is_available)
         VALUES
           ($1, $3, $4, 'Samosa', 12000, true),
           ($2, $3, $4, 'Chai', 5000, true)`,
        [ITEM_1_ID, ITEM_2_ID, RESTAURANT_ID, CATEGORY_ID]
      );
    } finally {
      await admin.end();
    }

    const apiPool = await createAppApiUserPool(TEST_DB_URL!);

    try {
      const guestJoin = new GuestJoinService(apiPool, "test-phone-hmac-secret");
      const menuService = new MenuService(apiPool);
      const cartsService = new CartsService(apiPool, menuService);
      const wsTicketsService = new WsTicketsService(apiPool);
      const kitchenService = new KitchenService(apiPool);
      const loyaltyService = new LoyaltyService(
        apiPool,
        NOOP_EMAIL_SENDER,
        "test-otp-hmac-secret",
        "test-phone-hmac-secret"
      );

      let session1Id = "";
      let diner1Id = "";

      await t.test(
        "1 & 2. Two phones joining at once produce one controller; lookup_guest_session_by_token_hash resolves guest",
        async () => {
          const s1 = "44444444-4444-4444-8444-444444444441";
          session1Id = s1;
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, control_claim_expires_at)
               VALUES ($1, $2, $3, '1234', now() + interval '10 minutes')`,
              [s1, RESTAURANT_ID, TABLE_1_ID]
            );
          });

          const [res1, res2] = await Promise.all([
            guestJoin.joinTable({
              qrToken: "qr-t1",
              code: "1234",
              phone: "+919876543210",
              deviceId: "device-phone-1",
              ip: "10.0.0.1",
            }),
            guestJoin.joinTable({
              qrToken: "qr-t1",
              code: "1234",
              phone: "+919876543211",
              deviceId: "device-phone-2",
              ip: "10.0.0.2",
            }),
          ]);

          const [lookup1, lookup2] = await Promise.all([
            apiPool.query<{
              restaurant_id: string;
              table_session_id: string;
              is_controller: boolean;
              primary_diner_id: string;
            }>(`SELECT * FROM app.lookup_guest_session_by_token_hash($1)`, [
              hashOpaqueToken(res1.guestToken),
            ]),
            apiPool.query<{
              restaurant_id: string;
              table_session_id: string;
              is_controller: boolean;
              primary_diner_id: string;
            }>(`SELECT * FROM app.lookup_guest_session_by_token_hash($1)`, [
              hashOpaqueToken(res2.guestToken),
            ]),
          ]);
          assert.equal(lookup1.rowCount, 1);
          assert.equal(lookup2.rowCount, 1);

          const rows = [lookup1.rows[0]!, lookup2.rows[0]!];
          const controllers = rows.filter((r) => r.is_controller);
          const nonControllers = rows.filter((r) => !r.is_controller);
          assert.equal(controllers.length, 1);
          assert.equal(nonControllers.length, 1);

          const controller = controllers[0]!;
          assert.equal(controller.restaurant_id, RESTAURANT_ID);
          assert.equal(controller.table_session_id, s1);
          assert.equal(controller.is_controller, true);
          diner1Id = controller.primary_diner_id;
        }
      );

      await t.test("3. 5-per-device and 15-per-table lockouts", async () => {
        const s2 = "44444444-4444-4444-8444-444444444442";
        await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
          await client.query(
            `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, control_claim_expires_at)
             VALUES ($1, $2, $3, '5678', now() + interval '10 minutes')`,
            [s2, RESTAURANT_ID, TABLE_2_ID]
          );
        });

        // 5 wrong attempts on device A -> 6th attempt gets DEVICE_LOCKED
        for (let i = 0; i < 5; i++) {
          await assert.rejects(
            () =>
              guestJoin.joinTable({
                qrToken: "qr-t2",
                code: "0000",
                phone: "+919876543299",
                deviceId: "bad-device-a",
                ip: `10.1.0.${i}`,
              }),
            (err: unknown) => err instanceof GuestJoinError && err.code === "WRONG_TABLE_CODE"
          );
        }
        await assert.rejects(
          () =>
            guestJoin.joinTable({
              qrToken: "qr-t2",
              code: "5678",
              phone: "+919876543299",
              deviceId: "bad-device-a",
              ip: "10.1.0.99",
            }),
          (err: unknown) => err instanceof GuestJoinError && err.code === "DEVICE_LOCKED"
        );

        // 10 more wrong attempts across 2 other devices (total 15 wrong on table T2) -> TABLE_JOIN_LOCKED
        for (let d = 0; d < 2; d++) {
          for (let i = 0; i < 5; i++) {
            await assert.rejects(
              () =>
                guestJoin.joinTable({
                  qrToken: "qr-t2",
                  code: "0000",
                  phone: "+919876543299",
                  deviceId: `bad-device-${d + 10}`,
                  ip: `10.2.${d}.${i}`,
                }),
              (err: unknown) => err instanceof GuestJoinError && err.code === "WRONG_TABLE_CODE"
            );
          }
        }
        await assert.rejects(
          () =>
            guestJoin.joinTable({
              qrToken: "qr-t2",
              code: "5678",
              phone: "+919876543299",
              deviceId: "fresh-device",
              ip: "10.2.9.9",
            }),
          (err: unknown) => err instanceof GuestJoinError && err.code === "TABLE_JOIN_LOCKED"
        );
      });

      await t.test(
        "4 & 5. Duplicate cart submit creates one order; sold-out item rejected inside order transaction",
        async () => {
          const cart1 = await cartsService.addItem(RESTAURANT_ID, session1Id, {
            menuItemId: ITEM_1_ID,
            quantity: 2,
            expectedVersion: 0,
          });

          const [orderA, orderB] = await Promise.all([
            cartsService.submitCart(RESTAURANT_ID, session1Id, {
              expectedVersion: cart1.version,
              idempotencyKey: "dup-submit-key-1",
            }),
            cartsService.submitCart(RESTAURANT_ID, session1Id, {
              expectedVersion: cart1.version,
              idempotencyKey: "dup-submit-key-1",
            }),
          ]);
          assert.equal(orderA.id, orderB.id);

          const countRes = await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) =>
            client.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt FROM orders WHERE table_session_id = $1`,
              [session1Id]
            )
          );
          assert.equal(countRes.rows[0]?.cnt, "1");

          // Add item 2, then mark it unavailable before submitCart
          const cart2 = await cartsService.addItem(RESTAURANT_ID, session1Id, {
            menuItemId: ITEM_2_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(`UPDATE menu_items SET is_available = false WHERE id = $1`, [
              ITEM_2_ID,
            ]);
          });

          await assert.rejects(
            () =>
              cartsService.submitCart(RESTAURANT_ID, session1Id, {
                expectedVersion: cart2.version,
                idempotencyKey: "sold-out-submit-key",
              }),
            (err: unknown) => err instanceof ItemsUnavailableError
          );

          const countAfterRes = await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) =>
            client.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt FROM orders WHERE table_session_id = $1`,
              [session1Id]
            )
          );
          assert.equal(countAfterRes.rows[0]?.cnt, "1");
        }
      );

      await t.test("6. ws_ticket consumed once under concurrent attempts", async () => {
        const issued = await wsTicketsService.issueTicket({
          actorType: "guest",
          restaurantId: RESTAURANT_ID,
          tableSessionId: session1Id,
          tableId: TABLE_1_ID,
          ip: "10.0.0.1",
        });

        const [c1, c2, c3] = await Promise.all([
          wsTicketsService.consumeTicket(issued.ticket),
          wsTicketsService.consumeTicket(issued.ticket),
          wsTicketsService.consumeTicket(issued.ticket),
        ]);
        const succeeded = [c1, c2, c3].filter((x) => x !== null);
        assert.equal(succeeded.length, 1);
        assert.equal(succeeded[0]?.tableSessionId, session1Id);
      });

      await t.test(
        "7. Kitchen queue shows only Accepted, Preparing, Ready and unacknowledged Cancelled orders",
        async () => {
          const s3 = "44444444-4444-4444-8444-444444444443";
          const oPlaced = "55555555-5555-4555-8555-555555555501";
          const oAccepted = "55555555-5555-4555-8555-555555555502";
          const oPreparing = "55555555-5555-4555-8555-555555555503";
          const oReady = "55555555-5555-4555-8555-555555555504";
          const oServed = "55555555-5555-4555-8555-555555555505";
          const oCancelUnack = "55555555-5555-4555-8555-555555555506";
          const oCancelAck = "55555555-5555-4555-8555-555555555507";

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code)
               VALUES ($1, $2, $3, '9999')`,
              [s3, RESTAURANT_ID, TABLE_3_ID]
            );
            await client.query(
              `INSERT INTO orders (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise, idempotency_key, cancel_acknowledged_at)
               VALUES
                 ($1, $8, $9, 'Placed', 100, 5, 105, 'kq-1', NULL),
                 ($2, $8, $9, 'Accepted', 100, 5, 105, 'kq-2', NULL),
                 ($3, $8, $9, 'Preparing', 100, 5, 105, 'kq-3', NULL),
                 ($4, $8, $9, 'Ready', 100, 5, 105, 'kq-4', NULL),
                 ($5, $8, $9, 'Served', 100, 5, 105, 'kq-5', NULL),
                 ($6, $8, $9, 'Cancelled', 100, 5, 105, 'kq-6', NULL),
                 ($7, $8, $9, 'Cancelled', 100, 5, 105, 'kq-7', now())`,
              [oPlaced, oAccepted, oPreparing, oReady, oServed, oCancelUnack, oCancelAck, RESTAURANT_ID, s3]
            );
          });

          const tickets = await kitchenService.listTickets(RESTAURANT_ID);
          const ids = new Set(tickets.map((tk) => tk.orderId));
          assert.ok(ids.has(oAccepted));
          assert.ok(ids.has(oPreparing));
          assert.ok(ids.has(oReady));
          assert.ok(ids.has(oCancelUnack));
          assert.ok(!ids.has(oPlaced));
          assert.ok(!ids.has(oServed));
          assert.ok(!ids.has(oCancelAck));
        }
      );

      await t.test(
        "8. One loyalty offer decision and one rating per bill; stamp earning with one-per-day rule",
        async () => {
          const bill1Id = "66666666-6666-4666-8666-666666666601";
          const bill2Id = "66666666-6666-4666-8666-666666666602";
          const cardId = "66666666-6666-4666-8666-666666666603";
          const s4 = "66666666-6666-4666-8666-666666666604";

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO loyalty_cards (id, restaurant_id, primary_diner_id, stamp_count)
               VALUES ($1, $2, $3, 0)`,
              [cardId, RESTAURANT_ID, diner1Id]
            );
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id)
               VALUES ($1, $2, $3, '4321', $4)`,
              [s4, RESTAURANT_ID, TABLE_3_ID, diner1Id]
            );
            await client.query(
              `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
               VALUES
                 ($1, $3, $4, 'paid', 10000, 500, 10500),
                 ($2, $3, $5, 'paid', 10000, 500, 10500)`,
              [bill1Id, bill2Id, RESTAURANT_ID, session1Id, s4]
            );
          });

          // One loyalty offer decision per bill
          const offerRes = await loyaltyService.recordOfferOutcome({
            restaurantId: RESTAURANT_ID,
            primaryDinerId: diner1Id,
            billId: bill1Id,
            outcome: "accepted",
          });
          assert.equal(offerRes.outcome, "accepted");
          await assert.rejects(
            () =>
              loyaltyService.recordOfferOutcome({
                restaurantId: RESTAURANT_ID,
                primaryDinerId: diner1Id,
                billId: bill1Id,
                outcome: "declined",
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.code === "OFFER_ALREADY_DECIDED"
          );

          // One rating per bill
          const rateRes = await loyaltyService.submitRating({
            restaurantId: RESTAURANT_ID,
            billId: bill1Id,
            score: 5,
            privateFeedback: "Awesome",
          });
          assert.equal(rateRes.score, 5);
          await assert.rejects(
            () =>
              loyaltyService.submitRating({
                restaurantId: RESTAURANT_ID,
                billId: bill1Id,
                score: 2,
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.code === "BILL_ALREADY_RATED"
          );

          // Stamp earning: first paid bill today issues 1 stamp; second paid bill today for same diner is skipped
          const stamp1 = await loyaltyService.issueStampForPaidBill(RESTAURANT_ID, bill1Id);
          assert.equal(stamp1.issued, true);
          const stamp2 = await loyaltyService.issueStampForPaidBill(RESTAURANT_ID, bill2Id);
          assert.equal(stamp2.issued, false);

          const card = await loyaltyService.getCard(RESTAURANT_ID, cardId);
          assert.equal(card.stampCount, 1);
        }
      );
    } finally {
      await apiPool.end();
    }
  }
);
