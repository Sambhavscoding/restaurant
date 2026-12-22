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
import { StaffAuthService, AuthServiceError } from "../auth/staff-auth.service.js";
import { hmacOtp } from "../auth/otp-crypto.js";
import { OrderServiceError, OrdersService } from "../modules/orders/orders.service.js";
import { ServiceRequestsService } from "../modules/service-requests/service-requests.service.js";
import { BillingService } from "../modules/billing/billing.service.js";
import { PaymentsService, PaymentsServiceError } from "../modules/payments/payments.service.js";
import { TestPaymentSimulatorAdapter } from "../modules/payments/payment-gateway.adapter.js";
import { AiOrderingService } from "../modules/ai-ordering/ai-ordering.service.js";
import { DummyBenchmarkAiAdapter } from "../modules/ai-ordering/ai-adapter.js";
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
      await applyMigrations(admin);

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
           ($1, $4, $5, 'T1', 'qr-t1', 'Occupied'),
           ($2, $4, $5, 'T2', 'qr-t2', 'Occupied'),
           ($3, $4, $5, 'T3', 'qr-t3', 'Occupied')`,
        [TABLE_1_ID, TABLE_2_ID, TABLE_3_ID, RESTAURANT_ID, OUTLET_ID]
      );
      await admin.query(
        `INSERT INTO menu_categories (id, restaurant_id, name_en) VALUES ($1, $2, 'Starters')`,
        [CATEGORY_ID, RESTAURANT_ID]
      );
      await admin.query(
        `INSERT INTO menu_items (id, restaurant_id, category_id, name_en, price_paise, is_available)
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

          const settled = await Promise.allSettled([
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

          const fulfilled = settled.filter(
            (s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof guestJoin.joinTable>>> =>
              s.status === "fulfilled"
          );
          const rejected = settled.filter(
            (s): s is PromiseRejectedResult => s.status === "rejected"
          );
          assert.equal(fulfilled.length, 1);
          assert.equal(rejected.length, 1);
          assert.ok(
            rejected[0]?.reason instanceof GuestJoinError &&
              rejected[0].reason.code === "TABLE_ALREADY_CONTROLLED"
          );

          const lookup = await apiPool.query<{
            restaurant_id: string;
            table_session_id: string;
            primary_diner_id: string;
            controller_revoked_at: Date | null;
          }>(`SELECT * FROM app.lookup_guest_session_by_token_hash($1)`, [
            hashOpaqueToken(fulfilled[0]!.value.guestToken),
          ]);
          assert.equal(lookup.rowCount, 1);

          const controller = lookup.rows[0]!;
          assert.equal(controller.restaurant_id, RESTAURANT_ID);
          assert.equal(controller.table_session_id, s1);
          assert.equal(controller.controller_revoked_at, null);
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
            (err: unknown) => err instanceof GuestJoinError && err.statusCode === 401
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
              (err: unknown) => err instanceof GuestJoinError && err.statusCode === 401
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

          const orderA = await cartsService.submitCart(RESTAURANT_ID, session1Id, {
            expectedVersion: cart1.version,
            idempotencyKey: "dup-submit-key-1",
          });
          const orderB = await cartsService.submitCart(RESTAURANT_ID, session1Id, {
            expectedVersion: cart1.version,
            idempotencyKey: "dup-submit-key-1",
          });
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
              `INSERT INTO orders (id, restaurant_id, table_session_id, status, idempotency_key, cancel_acknowledged_at)
               VALUES
                 ($1, $8, $9, 'Sent', 'kq-1', NULL),
                 ($2, $8, $9, 'Accepted', 'kq-2', NULL),
                 ($3, $8, $9, 'Preparing', 'kq-3', NULL),
                 ($4, $8, $9, 'Ready', 'kq-4', NULL),
                 ($5, $8, $9, 'Served', 'kq-5', NULL),
                 ($6, $8, $9, 'Cancelled', 'kq-6', NULL),
                 ($7, $8, $9, 'Cancelled', 'kq-7', now())`,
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
              `INSERT INTO loyalty_cards (id, restaurant_id, primary_diner_id, verified_email, stamp_count)
               VALUES ($1, $2, $3, 'diner1@example.com', 0)`,
              [cardId, RESTAURANT_ID, diner1Id]
            );
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id, status)
               VALUES ($1, $2, $3, '4321', $4, 'closed')`,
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
            tableSessionId: session1Id,
            billId: bill1Id,
            score: 5,
            privateFeedback: "Awesome",
          });
          assert.equal(rateRes.score, 5);
          await assert.rejects(
            () =>
              loyaltyService.submitRating({
                restaurantId: RESTAURANT_ID,
                tableSessionId: session1Id,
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

      await t.test(
        "9. Bug Class 1 regression: 5 wrong staff OTPs and 5 wrong loyalty OTPs persist wrong_attempts + invalidated_at and refuse 6th attempt",
        async () => {
          const staffId = "77777777-7777-4777-8777-777777777701";
          const otpSecret = "test-otp-hmac-secret";
          const staffAuth = new StaffAuthService(apiPool, NOOP_EMAIL_SENDER, otpSecret);
          const staffChallengeId = "77777777-7777-4777-8777-777777777702";
          const loyaltyChallengeId = "77777777-7777-4777-8777-777777777703";

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO staff_memberships (id, restaurant_id, email, display_name, role)
               VALUES ($1, $2, 'lockout-staff@example.com', 'Lockout Staff', 'admin')`,
              [staffId, RESTAURANT_ID]
            );
            await client.query(
              `INSERT INTO otp_challenges (
                 id, restaurant_id, purpose, staff_id, email_normalized, code_hmac, expires_at, ip_hash, device_hash
               )
               VALUES ($1, $2, 'staff_login', $3, 'lockout-staff@example.com', $4, now() + interval '10 minutes', 'ip1', 'dev1')`,
              [staffChallengeId, RESTAURANT_ID, staffId, hmacOtp("112233", staffId, otpSecret)]
            );
            await client.query(
              `INSERT INTO otp_challenges (
                 id, restaurant_id, purpose, primary_diner_id, email_normalized, code_hmac, expires_at, ip_hash, device_hash
               )
               VALUES ($1, $2, 'loyalty_access', $3, 'diner1@example.com', $4, now() + interval '10 minutes', 'ip2', 'dev2')`,
              [loyaltyChallengeId, RESTAURANT_ID, diner1Id, hmacOtp("445566", diner1Id, otpSecret)]
            );
          });

          // 5 wrong staff OTP attempts -> 6th with valid code "112233" must fail
          for (let i = 0; i < 5; i++) {
            await assert.rejects(
              () =>
                staffAuth.verifyOtp({
                  email: "lockout-staff@example.com",
                  code: "000000",
                  restaurantSlug: "scenario-bistro",
                }),
              (err: unknown) => err instanceof AuthServiceError && err.code === "INVALID_CREDENTIALS"
            );
          }

          const staffRow = await withTenantTransaction(apiPool, RESTAURANT_ID, (client) =>
            client.query<{ wrong_attempts: number; invalidated_at: Date | null }>(
              `SELECT wrong_attempts, invalidated_at FROM otp_challenges WHERE id = $1`,
              [staffChallengeId]
            )
          );
          assert.equal(staffRow.rows[0]?.wrong_attempts, 5);
          assert.ok(staffRow.rows[0]?.invalidated_at !== null);

          await assert.rejects(
            () =>
              staffAuth.verifyOtp({
                email: "lockout-staff@example.com",
                code: "112233",
                restaurantSlug: "scenario-bistro",
              }),
            (err: unknown) => err instanceof AuthServiceError && err.code === "INVALID_CREDENTIALS"
          );

          // 5 wrong loyalty OTP attempts -> 6th with valid code "445566" must fail
          for (let i = 0; i < 5; i++) {
            await assert.rejects(
              () =>
                loyaltyService.verifyOtp({
                  restaurantSlug: "scenario-bistro",
                  phone: "+919876543210",
                  code: "000000",
                  purpose: "access",
                }),
              (err: unknown) => err instanceof LoyaltyServiceError && err.code === "INVALID_OTP"
            );
          }

          const loyRow = await withTenantTransaction(apiPool, RESTAURANT_ID, (client) =>
            client.query<{ wrong_attempts: number; invalidated_at: Date | null }>(
              `SELECT wrong_attempts, invalidated_at FROM otp_challenges WHERE id = $1`,
              [loyaltyChallengeId]
            )
          );
          assert.equal(loyRow.rows[0]?.wrong_attempts, 5);
          assert.ok(loyRow.rows[0]?.invalidated_at !== null);

          await assert.rejects(
            () =>
              loyaltyService.verifyOtp({
                restaurantSlug: "scenario-bistro",
                phone: "+919876543210",
                code: "445566",
                purpose: "access",
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.code === "INVALID_OTP"
          );
        }
      );

      await t.test(
        "10. Main ordering path: menu read -> cart submit -> accept/preparing/ready/served -> service request -> bill -> online payment + webhook + cash -> stamp",
        async () => {
          const staffId = "77777777-7777-4777-8777-777777777701";
          const ordersService = new OrdersService(apiPool, menuService);
          const srService = new ServiceRequestsService(apiPool);
          const billingService = new BillingService(apiPool);
          const gateway = new TestPaymentSimulatorAdapter();
          const paymentsService = new PaymentsService(apiPool, gateway, billingService);

          // 1. Guest menu read
          const menu = await menuService.getPublicMenu({ restaurantId: RESTAURANT_ID });
          assert.ok(menu.categories.length >= 1);
          assert.ok(menu.items.some((it) => it.id === ITEM_1_ID));

          // 2. Cart submit -> accept -> preparing -> ready -> served
          const s5 = "88888888-8888-4888-8888-888888888801";
          const s6 = "88888888-8888-4888-8888-888888888802";
          const t4 = "88888888-8888-4888-8888-888888888803";
          const t5 = "88888888-8888-4888-8888-888888888804";

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, status, assigned_waiter_id)
               VALUES
                 ($1, $3, $4, 'T4', 'qr-t4', 'Occupied', $5),
                 ($2, $3, $4, 'T5', 'qr-t5', 'Occupied', $5)`,
              [t4, t5, RESTAURANT_ID, OUTLET_ID, staffId]
            );
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id)
               VALUES
                 ($1, $3, $4, '2468', $5),
                 ($2, $3, $6, '1357', $5)`,
              [s5, s6, RESTAURANT_ID, t4, diner1Id, t5]
            );
          });

          const cart = await cartsService.addItem(RESTAURANT_ID, s5, {
            menuItemId: ITEM_1_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          const order = await cartsService.submitCart(RESTAURANT_ID, s5, {
            expectedVersion: cart.version,
            idempotencyKey: "main-path-order-1",
          });
          assert.equal(order.status, "Sent");

          const accepted = await ordersService.acceptOrder(RESTAURANT_ID, staffId, order.id);
          assert.equal(accepted.status, "Accepted");

          await kitchenService.startTicket(RESTAURANT_ID, staffId, order.id);
          await kitchenService.markTicketReady(RESTAURANT_ID, staffId, order.id);
          await ordersService.markOrderServed(RESTAURANT_ID, staffId, order.id);

          // 3. Service request create -> list -> acknowledge -> resolve
          const sr = await srService.createRequest(RESTAURANT_ID, s5, "water");
          const staffSrs = await srService.listStaffRequests(RESTAURANT_ID, staffId, "admin");
          assert.ok(staffSrs.some((r) => r.id === sr.id));
          await srService.acknowledgeRequest(RESTAURANT_ID, staffId, "admin", sr.id);
          const resolvedSr = await srService.resolveRequest(RESTAURANT_ID, staffId, "admin", sr.id);
          assert.equal(resolvedSr.status, "resolved");

          // 4. Bill calculation -> online payment attempt -> webhook settles bill & closes session
          const bill = await billingService.recalculateAndGetBill(RESTAURANT_ID, s5);
          assert.ok(bill.totalPaise > 0);
          assert.equal(bill.status, "open");

          const attempt = await paymentsService.createOnlineAttempt({
            restaurantId: RESTAURANT_ID,
            tableSessionId: s5,
            method: "upi",
            amountPaise: bill.totalPaise,
            idempotencyKey: "pay-online-1",
          });
          assert.ok(attempt.providerPaymentId);

          const webhookPayload = {
            eventId: "evt-main-path-1",
            providerPaymentId: attempt.providerPaymentId!,
            billId: bill.id,
            amountPaise: bill.totalPaise,
            status: "succeeded" as const,
          };
          const rawBody = JSON.stringify(webhookPayload);
          const signature = gateway.signWebhookPayload(rawBody);
          const whResult = await paymentsService.handleWebhook({
            rawBody,
            signature,
            payload: webhookPayload,
          });
          assert.equal(whResult.status, "succeeded");

          // 5. Cash verification on second session
          const cart6 = await cartsService.addItem(RESTAURANT_ID, s6, {
            menuItemId: ITEM_1_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          const order6 = await cartsService.submitCart(RESTAURANT_ID, s6, {
            expectedVersion: cart6.version,
            idempotencyKey: "main-path-order-2",
          });
          await ordersService.acceptOrder(RESTAURANT_ID, staffId, order6.id);
          const bill6 = await billingService.recalculateAndGetBill(RESTAURANT_ID, s6);
          const req6 = await billingService.requestBill(RESTAURANT_ID, s6);
          assert.ok(req6.billRequestedAt);
          const intent6 = await paymentsService.createCashIntent({
            restaurantId: RESTAURANT_ID,
            tableSessionId: s6,
            idempotencyKey: "pay-cash-intent-1",
          });
          assert.equal(intent6.bill.hasPendingCashAttempt, true);
          await assert.rejects(
            () =>
              paymentsService.verifyCashPayment({
                restaurantId: RESTAURANT_ID,
                billId: bill6.id,
                adminStaffId: staffId,
                idempotencyKey: "pay-cash-early",
              }),
            (err: unknown) =>
              err instanceof Error && "code" in err && (err as { code: string }).code === "CASH_NOT_COLLECTED"
          );
          const collected6 = await paymentsService.markCashCollected({
            restaurantId: RESTAURANT_ID,
            staffId,
            billId: bill6.id,
          });
          assert.ok(collected6.bill.cashCollectedAt);
          const cashRes = await paymentsService.verifyCashPayment({
            restaurantId: RESTAURANT_ID,
            billId: bill6.id,
            adminStaffId: staffId,
            idempotencyKey: "pay-cash-1",
          });
          assert.equal(cashRes.bill.status, "paid");
          assert.equal(cashRes.bill.paidMethod, "cash");

          // 6. Loyalty stamp attempt after paid bill (already earned today in subtest 8, so issued=false cleanly)
          const stampRes = await loyaltyService.issueStampForPaidBill(RESTAURANT_ID, bill.id);
          assert.equal(typeof stampRes.issued, "boolean");
        }
      );

      await t.test(
        "10) Imported mutton menu retrieval, chat browse, and tenant isolation",
        async () => {
          const REST_B = "44444444-4444-4444-8444-444444444444";
          const STAFF_B = "44444444-4444-4444-8444-444444444445";
          let staffAId = "";
          let dinerAId = "";
          const adminClient = await createAdminClient(TEST_DB_URL!);
          try {
            const sRes = await adminClient.query<{ id: string }>(
              `SELECT id FROM staff_memberships WHERE restaurant_id = $1 LIMIT 1`,
              [RESTAURANT_ID]
            );
            staffAId = sRes.rows[0]!.id;
            const dRes = await adminClient.query<{ id: string }>(
              `SELECT id FROM primary_diners WHERE restaurant_id = $1 LIMIT 1`,
              [RESTAURANT_ID]
            );
            dinerAId = dRes.rows[0]!.id;
            await adminClient.query(
              `INSERT INTO restaurants (id, slug, name) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
              [REST_B, "tenant-b-chat", "Tenant B Kitchen"]
            );
            await adminClient.query(
              `INSERT INTO staff_memberships (id, restaurant_id, role, display_name, email)
               VALUES ($1, $2, 'admin', 'Admin B', 'admin-b@example.com')
               ON CONFLICT (id) DO NOTHING`,
              [STAFF_B, REST_B]
            );
          } finally {
            await adminClient.end();
          }

          // Seed 13+ non-mutton items + 4 mutton items into RESTAURANT_ID
          const catImported = await menuService.createCategory(RESTAURANT_ID, staffAId, {
            nameEn: "Imported Menu",
            sortOrder: 10,
          });
          const catBiryani = await menuService.createCategory(RESTAURANT_ID, staffAId, {
            nameEn: "Biryani",
            sortOrder: 11,
          });
          const catSides = await menuService.createCategory(RESTAURANT_ID, staffAId, {
            nameEn: "Side Dishes",
            sortOrder: 12,
          });

          for (const [idx, name] of [
            "Aloo Biryani",
            "Aloo Roll",
            "Butter Naan",
            "Chicken Biryani (Full)",
            "Chicken Biryani (Half)",
            "Chicken Fried Rice",
            "Chicken Hakka Noodles",
            "Chicken Kasha (4Pc.)",
            "Chicken Lollypop (8Pc.)",
            "Chilli Paneer (8Pc.)",
            "Egg Biryani",
            "Lachcha Paratha",
            "Plain Naan",
          ].entries()) {
            await menuService.createMenuItem(RESTAURANT_ID, staffAId, {
              categoryId: catImported.id,
              nameEn: name,
              pricePaise: (80 + idx * 5) * 100,
              prepMinutes: 15,
              dietaryTag:
                name.includes("Aloo") ||
                name.includes("Naan") ||
                name.includes("Paratha") ||
                name.includes("Paneer")
                  ? "veg"
                  : "non_veg",
            });
          }

          await menuService.createMenuItem(RESTAURANT_ID, staffAId, {
            categoryId: catSides.id,
            nameEn: "Chicken Begum Bahar (4Pc.)",
            descriptionEn: "Side dish with chicken or mutton.",
            pricePaise: 15000,
            prepMinutes: 15,
            dietaryTag: "non_veg",
          });

          await menuService.createMenuItem(RESTAURANT_ID, staffAId, {
            categoryId: catBiryani.id,
            nameEn: "Mutton Biryani (Full)",
            nameHi: "मटन बिरयानी (फुल)",
            nameBn: "মাটন বিরিয়ানি (ফুল)",
            pricePaise: 16000,
            prepMinutes: 20,
            dietaryTag: "non_veg",
            searchAliases: ["mutton biryani"],
          });
          await menuService.createMenuItem(RESTAURANT_ID, staffAId, {
            categoryId: catBiryani.id,
            nameEn: "Mutton Biryani (Half)",
            nameHi: "मटन बिरयानी (हाफ)",
            nameBn: "মাটন বিরিয়ানি (হাফ)",
            pricePaise: 11000,
            prepMinutes: 20,
            dietaryTag: "non_veg",
            searchAliases: ["mutton biryani half"],
          });
          await menuService.createMenuItem(RESTAURANT_ID, staffAId, {
            categoryId: catSides.id,
            nameEn: "Mutton Kasha (2Pc.)",
            nameHi: "मटन कशा (2 पीस)",
            nameBn: "মাটন কষা (২ পিস)",
            pricePaise: 13000,
            prepMinutes: 20,
            dietaryTag: "non_veg",
            searchAliases: ["mutton kosha"],
          });
          await menuService.createMenuItem(RESTAURANT_ID, staffAId, {
            categoryId: catSides.id,
            nameEn: "Mutton Kasha (4Pc.)",
            nameHi: "मटन कशा (4 पीस)",
            nameBn: "মাটন কষা (৪ পিস)",
            pricePaise: 24000,
            prepMinutes: 20,
            dietaryTag: "non_veg",
            searchAliases: ["mutton kosha"],
          });

          // Seed a distinct mutton dish in Tenant B to prove tenant isolation
          const catB = await menuService.createCategory(REST_B, STAFF_B, {
            nameEn: "Specials",
            sortOrder: 1,
          });
          await menuService.createMenuItem(REST_B, STAFF_B, {
            categoryId: catB.id,
            nameEn: "Tenant B Mutton Haleem",
            pricePaise: 29900,
            prepMinutes: 20,
            dietaryTag: "non_veg",
          });

          const searchRes = await menuService.searchPublicMenu(
            { restaurantId: RESTAURANT_ID },
            "hey i want to have something with mutton"
          );
          assert.deepEqual(
            searchRes.items.map((i) => i.nameEn),
            [
              "Mutton Biryani (Full)",
              "Mutton Biryani (Half)",
              "Mutton Kasha (2Pc.)",
              "Mutton Kasha (4Pc.)",
            ]
          );
          assert.ok(!searchRes.items.some((i) => i.nameEn.includes("Tenant B")));

          // Verify chat path against real Postgres session
          const sessionChat = "88888888-8888-4888-8888-888888888899";
          const tableChat = "88888888-8888-4888-8888-888888888897";
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, status)
               VALUES ($1, $2, $3, 'T99', 'qr-t99', 'Occupied')`,
              [tableChat, RESTAURANT_ID, OUTLET_ID]
            );
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id)
               VALUES ($1, $2, $3, '7359', $4)`,
              [sessionChat, RESTAURANT_ID, tableChat, dinerAId]
            );
          });

          const aiService = new AiOrderingService(
            menuService,
            cartsService,
            new DummyBenchmarkAiAdapter(),
            undefined,
            { pool: apiPool }
          );

          const browseRes = await aiService.handleChat(RESTAURANT_ID, sessionChat, {
            message: "hey i want to have something with mutton",
            language: "en",
            baseCartVersion: 0,
          });
          assert.equal(browseRes.intent, "menu_query");
          assert.equal(browseRes.fallbackToTapMenu, false);
          assert.ok(browseRes.reply.includes("Mutton Biryani (Full)"));
          assert.ok(browseRes.reply.includes("160"));
          assert.ok(!browseRes.reply.includes("Tenant B"));
          assert.ok(browseRes.quickReplies && browseRes.quickReplies.length === 4);

          const exactBugRes = await aiService.handleChat(RESTAURANT_ID, sessionChat, {
            message: "i want to eat something in mutton can you suggest me some",
            language: "en",
            baseCartVersion: 0,
          });
          assert.equal(exactBugRes.intent, "menu_query");
          assert.ok(exactBugRes.reply.includes("Mutton Biryani (Full)"));
          assert.ok(!exactBugRes.reply.includes("Chicken Begum Bahar"));
          assert.ok(!exactBugRes.reply.includes("Tenant B"));

          const addRes = await aiService.handleChat(RESTAURANT_ID, sessionChat, {
            message: "add 1 mutton biryani half",
            language: "en",
            baseCartVersion: 0,
          });
          assert.equal(addRes.intent, "propose_cart");
          assert.ok(addRes.proposal !== null);
          assert.ok(addRes.reply.includes("Mutton Biryani (Half)"));
          assert.ok(addRes.reply.includes("110"));

          // Sequential AI chat cart additions must preserve previous items in shared_cart_items
          const cartAfterFirst = await cartsService.applyProposal(RESTAURANT_ID, sessionChat, {
            proposalId: addRes.proposal!.id,
            expectedVersion: 0,
          });
          assert.equal(cartAfterFirst.items.length, 1);
          assert.equal(cartAfterFirst.items[0]?.nameEn, "Mutton Biryani (Half)");

          const addRes2 = await aiService.handleChat(RESTAURANT_ID, sessionChat, {
            message: "add 1 plain naan",
            language: "en",
            baseCartVersion: cartAfterFirst.version,
          });
          assert.equal(addRes2.intent, "propose_cart");
          assert.ok(addRes2.proposal !== null);

          const cartAfterSecond = await cartsService.applyProposal(RESTAURANT_ID, sessionChat, {
            proposalId: addRes2.proposal!.id,
            expectedVersion: cartAfterFirst.version,
          });
          assert.equal(cartAfterSecond.items.length, 2);
          assert.deepEqual(
            cartAfterSecond.items.map((i) => i.nameEn),
            ["Mutton Biryani (Half)", "Plain Naan"]
          );
        }
      );

      await t.test(
        "11) Table-level allergy hold on submit, clearing on check, Ready->Served cleanup, and stale allergy cleanup",
        async () => {
          const menuService = new MenuService(apiPool);
          const cartsService = new CartsService(apiPool, menuService);
          const ordersService = new OrdersService(apiPool, menuService);
          const kitchenService = new KitchenService(apiPool);

          const staff11Id = "11111111-1111-4111-8111-111111111199";
          let table11Id = "";
          let sess11Id = "";

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO staff_memberships (id, restaurant_id, role, display_name, email, is_active)
               VALUES ($1, $2, 'waiter', 'Allergy Waiter', 'allergy-waiter@test.local', true)
               ON CONFLICT DO NOTHING`,
              [staff11Id, RESTAURANT_ID]
            );
            const table11Res = await client.query<{ id: string }>(
              `INSERT INTO tables (restaurant_id, outlet_id, table_number, qr_token, status, assigned_waiter_id)
               VALUES ($1, $2, 'T-ALLERGY', 'qr-t-allergy', 'Occupied', $3)
               RETURNING id`,
              [RESTAURANT_ID, OUTLET_ID, staff11Id]
            );
            table11Id = table11Res.rows[0]!.id;
            const sess11Res = await client.query<{ id: string }>(
              `INSERT INTO table_sessions (restaurant_id, table_id, join_code, status)
               VALUES ($1, $2, '7391', 'active')
               RETURNING id`,
              [RESTAURANT_ID, table11Id]
            );
            sess11Id = sess11Res.rows[0]!.id;
          });

          // Order 1 with allergyText sets table_sessions.allergy_hold = true
          const c1 = await cartsService.addItem(RESTAURANT_ID, sess11Id, {
            menuItemId: ITEM_1_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          const ord1 = await cartsService.submitCart(RESTAURANT_ID, sess11Id, {
            expectedVersion: c1.version,
            idempotencyKey: "allergy-int-1",
            allergyText: "Peanut allergy",
          });
          assert.equal(ord1.status, "Allergy check pending");

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const sessAfter1 = await client.query<{ allergy_hold: boolean }>(
              `SELECT allergy_hold FROM table_sessions WHERE id = $1`,
              [sess11Id]
            );
            assert.equal(sessAfter1.rows[0]?.allergy_hold, true);
          });

          // Order 2 without allergyText is ALSO held as Allergy check pending
          const c2 = await cartsService.addItem(RESTAURANT_ID, sess11Id, {
            menuItemId: ITEM_1_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          const ord2 = await cartsService.submitCart(RESTAURANT_ID, sess11Id, {
            expectedVersion: c2.version,
            idempotencyKey: "allergy-int-2",
          });
          assert.equal(ord2.status, "Allergy check pending");

          // Waiter completes allergy check on ord1 -> clears table hold and records actor
          const checkedOrd1 = await ordersService.recordAllergyCheckAndAccept(
            RESTAURANT_ID,
            staff11Id,
            ord1.id,
            "waiter"
          );
          assert.equal(checkedOrd1.status, "Accepted");

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const sessAfterClear = await client.query<{
              allergy_hold: boolean;
              allergy_hold_cleared_by: string | null;
            }>(
              `SELECT allergy_hold, allergy_hold_cleared_by FROM table_sessions WHERE id = $1`,
              [sess11Id]
            );
            assert.equal(sessAfterClear.rows[0]?.allergy_hold, false);
            assert.equal(sessAfterClear.rows[0]?.allergy_hold_cleared_by, staff11Id);
          });

          // Order 3 after hold is cleared submits normally as Sent
          const c3 = await cartsService.addItem(RESTAURANT_ID, sess11Id, {
            menuItemId: ITEM_1_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          const ord3 = await cartsService.submitCart(RESTAURANT_ID, sess11Id, {
            expectedVersion: c3.version,
            idempotencyKey: "allergy-int-3",
          });
          assert.equal(ord3.status, "Sent");

          // markOrderServed rejects non-Ready, succeeds on Ready, and deletes allergy_declarations
          await assert.rejects(
            () => ordersService.markOrderServed(RESTAURANT_ID, staff11Id, ord1.id, "waiter"),
            (err: unknown) => err instanceof OrderServiceError && err.code === "INVALID_ORDER_STATE"
          );
          await kitchenService.startTicket(RESTAURANT_ID, staff11Id, ord1.id);
          await kitchenService.markTicketReady(RESTAURANT_ID, staff11Id, ord1.id);
          await ordersService.markOrderServed(RESTAURANT_ID, staff11Id, ord1.id, "waiter");

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const declAfterServed = await client.query(
              `SELECT id FROM allergy_declarations WHERE order_id = $1`,
              [ord1.id]
            );
            assert.equal(declAfterServed.rows.length, 0);

            // Stale allergy_declarations row on closed session is removed by cleanupExpiredAllergies()
            await client.query(
              `UPDATE table_sessions SET status = 'closed', closed_at = now() - interval '48 hours' WHERE id = $1`,
              [sess11Id]
            );
            await client.query(
              `INSERT INTO allergy_declarations (restaurant_id, order_id, details_text, created_at)
               VALUES ($1, $2, 'Stale allergy note', now() - interval '48 hours')`,
              [RESTAURANT_ID, ord2.id]
            );
          });

          const cleaned = await ordersService.cleanupExpiredAllergies();
          assert.ok(cleaned >= 1);

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const declAfterCleanup = await client.query(
              `SELECT id FROM allergy_declarations WHERE order_id = $1`,
              [ord2.id]
            );
            assert.equal(declAfterCleanup.rows.length, 0);
          });
        }
      );

      await t.test(
        "12) Payment simulator lock: non-test_only modes and guest simulatedOutcome are refused and bill stays open",
        async () => {
          const { loadApiConfig } = await import("../config/env.js");
          assert.equal(loadApiConfig({ NODE_ENV: "test", PAYMENT_MODE: "test_only" }).paymentMode, "test_only");
          assert.equal(loadApiConfig({ NODE_ENV: "test", PAYMENT_MODE: "gateway" }).paymentMode, "gateway");
          assert.equal(loadApiConfig({ NODE_ENV: "test", PAYMENT_MODE: "bogus" }).paymentMode, "disabled");
          assert.equal(loadApiConfig({ NODE_ENV: "test" }).paymentMode, "disabled");
          assert.throws(
            () => loadApiConfig({ NODE_ENV: "production", PAYMENT_MODE: "test_only" }),
            /Refusing to start in production/
          );

          const menuService = new MenuService(apiPool);
          const cartsService = new CartsService(apiPool, menuService);
          const ordersService = new OrdersService(apiPool, menuService);
          const billingService = new BillingService(apiPool);
          const gateway = new TestPaymentSimulatorAdapter();
          const paymentsService = new PaymentsService(apiPool, gateway, billingService);

          // Create an active session, order, bill, and pending UPI attempt
          let sess12Id = "";
          let staff12Id = "";
          const adminClient12 = await createAdminClient(TEST_DB_URL!);
          try {
            const sRes = await adminClient12.query<{ id: string }>(
              `SELECT id FROM staff_memberships WHERE restaurant_id = $1 LIMIT 1`,
              [RESTAURANT_ID]
            );
            staff12Id = sRes.rows[0]!.id;
          } finally {
            await adminClient12.end();
          }
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const t12Res = await client.query<{ id: string }>(
              `INSERT INTO tables (restaurant_id, outlet_id, table_number, qr_token, status, assigned_waiter_id)
               VALUES ($1, $2, 'T-SIMLOCK', 'qr-t-simlock', 'Occupied', $3)
               RETURNING id`,
              [RESTAURANT_ID, OUTLET_ID, staff12Id]
            );
            const s12Res = await client.query<{ id: string }>(
              `INSERT INTO table_sessions (restaurant_id, table_id, join_code, status)
               VALUES ($1, $2, '4321', 'active')
               RETURNING id`,
              [RESTAURANT_ID, t12Res.rows[0]!.id]
            );
            sess12Id = s12Res.rows[0]!.id;
          });
          const cart12 = await cartsService.addItem(RESTAURANT_ID, sess12Id, {
            menuItemId: ITEM_1_ID,
            quantity: 1,
            expectedVersion: 0,
          });
          const ord12 = await cartsService.submitCart(RESTAURANT_ID, sess12Id, {
            expectedVersion: cart12.version,
            idempotencyKey: "sim-lock-ord-1",
          });
          await ordersService.acceptOrder(RESTAURANT_ID, staff12Id, ord12.id);
          const bill12 = await billingService.recalculateAndGetBill(RESTAURANT_ID, sess12Id);
          const attempt12 = await paymentsService.createOnlineAttempt({
            restaurantId: RESTAURANT_ID,
            tableSessionId: sess12Id,
            method: "upi",
            amountPaise: bill12.totalPaise,
            idempotencyKey: "sim-lock-att-1",
          });

          // Even on PaymentsService directly, allowSimulation=false (default) refuses simulatedOutcome
          await assert.rejects(
            () =>
              paymentsService.reconcileAttempt({
                restaurantId: RESTAURANT_ID,
                attemptId: attempt12.id,
                simulatedOutcome: "succeeded",
              }),
            (err: unknown) => err instanceof Error && "code" in err && (err as { code: string }).code === "SIMULATOR_DISABLED"
          );

          const billStillOpen = await billingService.recalculateAndGetBill(RESTAURANT_ID, sess12Id);
          assert.equal(billStillOpen.status, "open");
        }
      );

      await t.test(
        "13) Loyalty ledger completeness, consistency invariant, and concurrent earn/redeem locking",
        async () => {
          let capturedCode = "";
          const captureSender = {
            sendStaffOtpEmail: async (payload: { code: string }) => {
              capturedCode = payload.code;
            },
          };
          const loyService = new LoyaltyService(
            apiPool,
            captureSender,
            "loyalty-test-secret",
            "loyalty-phone-secret"
          );

          const phone13 = "+91 99999 13131";
          const email13 = "diner13@example.com";
          await loyService.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: phone13,
            email: email13,
            purpose: "enroll",
            ip: "10.0.0.13",
            userAgent: "ua-13",
          });
          assert.match(capturedCode, /^\d{6}$/);

          const { card: enrolledCard } = await loyService.verifyOtp({
            restaurantSlug: "scenario-bistro",
            phone: phone13,
            code: capturedCode,
            purpose: "enroll",
          });
          assert.equal(enrolledCard.stampCount, 2);
          assert.equal(enrolledCard.ledger.length, 1);
          assert.equal(enrolledCard.ledger[0]!.delta, 2);
          assert.equal(enrolledCard.ledger[0]!.entryType, "enroll");
          assert.equal(enrolledCard.ledger[0]!.billId, null);

          // Create 2 paid bills for this diner on a fresh table
          let b13a = "";
          let b13b = "";
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const tRes = await client.query<{ id: string }>(
              `INSERT INTO tables (restaurant_id, outlet_id, table_number, qr_token, status)
               VALUES ($1, $2, 'T-LOY13', 'qr-t-loy13', 'Occupied')
               RETURNING id`,
              [RESTAURANT_ID, OUTLET_ID]
            );
            const tId = tRes.rows[0]!.id;
            const sResA = await client.query<{ id: string }>(
              `INSERT INTO table_sessions (restaurant_id, table_id, join_code, status, primary_diner_id)
               VALUES ($1, $2, '6111', 'closed', $3) RETURNING id`,
              [RESTAURANT_ID, tId, enrolledCard.primaryDinerId]
            );
            const sResB = await client.query<{ id: string }>(
              `INSERT INTO table_sessions (restaurant_id, table_id, join_code, status, primary_diner_id)
               VALUES ($1, $2, '6112', 'closed', $3) RETURNING id`,
              [RESTAURANT_ID, tId, enrolledCard.primaryDinerId]
            );
            const bResA = await client.query<{ id: string }>(
              `INSERT INTO bills (restaurant_id, table_session_id, subtotal_paise, tax_paise, total_paise, status, paid_method, paid_at)
               VALUES ($1, $2, 10000, 500, 10500, 'paid', 'cash', now()) RETURNING id`,
              [RESTAURANT_ID, sResA.rows[0]!.id]
            );
            const bResB = await client.query<{ id: string }>(
              `INSERT INTO bills (restaurant_id, table_session_id, subtotal_paise, tax_paise, total_paise, status, paid_method, paid_at)
               VALUES ($1, $2, 10000, 500, 10500, 'paid', 'cash', now()) RETURNING id`,
              [RESTAURANT_ID, sResB.rows[0]!.id]
            );
            b13a = bResA.rows[0]!.id;
            b13b = bResB.rows[0]!.id;
          });

          // Same-day paid bill after enrollment earns 0 extra stamps
          const sameDayEarn = await loyService.issueStampForPaidBill(RESTAURANT_ID, b13a);
          assert.equal(sameDayEarn.issued, false);

          // Move enrollment entry to yesterday, then run two simultaneous issueStampForPaidBill calls -> only 1 awards +1
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `UPDATE stamp_ledger_entries
               SET earned_date = CURRENT_DATE - 1
               WHERE loyalty_card_id = $1 AND entry_type = 'enroll'`,
              [enrolledCard.id]
            );
          });

          const [earnA, earnB] = await Promise.all([
            loyService.issueStampForPaidBill(RESTAURANT_ID, b13a),
            loyService.issueStampForPaidBill(RESTAURANT_ID, b13b),
          ]);
          assert.equal([earnA.issued, earnB.issued].filter(Boolean).length, 1);

          // Set card to 6 stamps cleanly via opening_balance/earn so ledger sum = 6, then race two 5-stamp redemptions
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO stamp_ledger_entries (
                 restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type
               )
               VALUES ($1, $2, $3, NULL, CURRENT_DATE - 2, 3, 'opening_balance')`,
              [RESTAURANT_ID, enrolledCard.id, enrolledCard.primaryDinerId]
            );
            await client.query(
              `UPDATE loyalty_cards SET stamp_count = 6 WHERE id = $1`,
              [enrolledCard.id]
            );
          });

          const [red1, red2] = await Promise.allSettled([
            loyService.redeemReward({
              restaurantId: RESTAURANT_ID,
              loyaltyCardId: enrolledCard.id,
              billId: b13a,
              rewardTier: "5_stamp",
              idempotencyKey: "race-red-1",
            }),
            loyService.redeemReward({
              restaurantId: RESTAURANT_ID,
              loyaltyCardId: enrolledCard.id,
              billId: b13b,
              rewardTier: "5_stamp",
              idempotencyKey: "race-red-2",
            }),
          ]);
          const fulfilled = [red1, red2].filter((r) => r.status === "fulfilled");
          const rejected = [red1, red2].filter((r) => r.status === "rejected");
          assert.equal(fulfilled.length, 1);
          assert.equal(rejected.length, 1);

          const finalCard = await loyService.getCard(RESTAURANT_ID, enrolledCard.id);
          assert.equal(finalCard.stampCount, 1);

          // Consistency invariant across ALL loyalty cards in DB: stamp_count === SUM(ledger.delta)
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const mismatchRes = await client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt
               FROM loyalty_cards lc
               WHERE lc.stamp_count <> COALESCE((
                 SELECT SUM(sle.delta)::int
                 FROM stamp_ledger_entries sle
                 WHERE sle.loyalty_card_id = lc.id
               ), 0)`
            );
            assert.equal(mismatchRes.rows[0]!.cnt, 0);
          });

          // Marketing consent opt-in, guard helper, and withdrawal in real Postgres
          const { hasActiveMarketingConsent } = await import(
            "../modules/loyalty/loyalty.service.js"
          );
          assert.equal(
            await withTenantTransaction(apiPool, RESTAURANT_ID, (c) =>
              hasActiveMarketingConsent(c, RESTAURANT_ID, enrolledCard.primaryDinerId)
            ),
            false
          );
          const optedInCard = await loyService.updateMarketingConsent({
            restaurantId: RESTAURANT_ID,
            loyaltyCardId: enrolledCard.id,
            optedIn: true,
            source: "loyalty_card",
          });
          assert.equal(optedInCard.marketingConsent?.optedIn, true);
          assert.equal(
            await withTenantTransaction(apiPool, RESTAURANT_ID, (c) =>
              hasActiveMarketingConsent(c, RESTAURANT_ID, enrolledCard.primaryDinerId)
            ),
            true
          );

          const optedOutCard = await loyService.updateMarketingConsent({
            restaurantId: RESTAURANT_ID,
            loyaltyCardId: enrolledCard.id,
            optedIn: false,
            source: "loyalty_card",
          });
          assert.equal(optedOutCard.marketingConsent?.optedIn, false);
          assert.ok(optedOutCard.marketingConsent?.withdrawnAt);
          assert.equal(
            await withTenantTransaction(apiPool, RESTAURANT_ID, (c) =>
              hasActiveMarketingConsent(c, RESTAURANT_ID, enrolledCard.primaryDinerId)
            ),
            false
          );
        }
      );

      await t.test(
        "14) Cross-table & cross-restaurant guest ownership checks against real Postgres (SEC-02, SEC-03, recordOfferOutcome)",
        async () => {
          const restOtherId = "99999999-9999-4999-8999-999999999901";
          const dinerAId = "99999999-9999-4999-8999-999999999902";
          const dinerBId = "99999999-9999-4999-8999-999999999903";
          const sessAId = "99999999-9999-4999-8999-999999999904";
          const sessBId = "99999999-9999-4999-8999-999999999905";
          const billAId = "99999999-9999-4999-8999-999999999906";
          const attemptAId = "99999999-9999-4999-8999-999999999907";

          const adm = await createAdminClient(TEST_DB_URL!);
          try {
            await adm.query(
              `INSERT INTO restaurants (id, slug, name) VALUES ($1, 'other-ownership-rest', 'Other Rest')`,
              [restOtherId]
            );
          } finally {
            await adm.end();
          }

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO primary_diners (id, restaurant_id, phone_hash, phone_last4)
               VALUES ($1, $3, 'hash-own-a', '1111'), ($2, $3, 'hash-own-b', '2222')`,
              [dinerAId, dinerBId, RESTAURANT_ID]
            );
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id, status)
               VALUES ($1, $3, $4, '1111', $5, 'closed'), ($2, $3, $4, '2222', $6, 'closed')`,
              [sessAId, sessBId, RESTAURANT_ID, TABLE_3_ID, dinerAId, dinerBId]
            );
            await client.query(
              `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
               VALUES ($1, $2, $3, 'open', 10000, 500, 10500)`,
              [billAId, RESTAURANT_ID, sessAId]
            );
            await client.query(
              `INSERT INTO payment_attempts (id, restaurant_id, bill_id, method, amount_paise, status, provider, provider_payment_id, idempotency_key)
               VALUES ($1, $2, $3, 'upi', 10500, 'pending', 'test_simulator', 'prov-own-a', 'own-idem-a')`,
              [attemptAId, RESTAURANT_ID, billAId]
            );
          });

          const billingSvc = new BillingService(apiPool);
          const paymentsSvc = new PaymentsService(
            apiPool,
            new TestPaymentSimulatorAdapter("test_only"),
            billingSvc
          );
          const loySvc = new LoyaltyService(
            apiPool,
            NOOP_EMAIL_SENDER,
            "test-otp-secret",
            "test-phone-secret"
          );

          // SEC-02: reconcileAttempt
          const ownAtt = await paymentsSvc.reconcileAttempt({
            restaurantId: RESTAURANT_ID,
            tableSessionId: sessAId,
            attemptId: attemptAId,
          });
          assert.equal(ownAtt.id, attemptAId);
          await assert.rejects(
            () =>
              paymentsSvc.reconcileAttempt({
                restaurantId: RESTAURANT_ID,
                tableSessionId: sessBId,
                attemptId: attemptAId,
              }),
            (err: unknown) => err instanceof PaymentsServiceError && err.statusCode === 404
          );
          await assert.rejects(
            () =>
              paymentsSvc.reconcileAttempt({
                restaurantId: restOtherId,
                tableSessionId: sessAId,
                attemptId: attemptAId,
              }),
            (err: unknown) => err instanceof PaymentsServiceError && err.statusCode === 404
          );
          // Admin tenant-wide access preserved
          const adminAtt = await paymentsSvc.reconcileAttempt({
            restaurantId: RESTAURANT_ID,
            attemptId: attemptAId,
          });
          assert.equal(adminAtt.id, attemptAId);

          // SEC-03: submitRating
          await assert.rejects(
            () =>
              loySvc.submitRating({
                restaurantId: RESTAURANT_ID,
                tableSessionId: sessBId,
                billId: billAId,
                score: 1,
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
          );
          await assert.rejects(
            () =>
              loySvc.submitRating({
                restaurantId: restOtherId,
                tableSessionId: sessAId,
                billId: billAId,
                score: 1,
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
          );
          const rated = await loySvc.submitRating({
            restaurantId: RESTAURANT_ID,
            tableSessionId: sessAId,
            billId: billAId,
            score: 5,
          });
          assert.equal(rated.score, 5);

          // Ownership Sweep: recordOfferOutcome
          await assert.rejects(
            () =>
              loySvc.recordOfferOutcome({
                restaurantId: RESTAURANT_ID,
                primaryDinerId: dinerBId,
                billId: billAId,
                outcome: "declined",
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
          );
          await assert.rejects(
            () =>
              loySvc.recordOfferOutcome({
                restaurantId: restOtherId,
                primaryDinerId: dinerAId,
                billId: billAId,
                outcome: "declined",
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
          );
          const offerOk = await loySvc.recordOfferOutcome({
            restaurantId: RESTAURANT_ID,
            primaryDinerId: dinerAId,
            billId: billAId,
            outcome: "accepted",
          });
          assert.equal(offerOk.outcome, "accepted");
        }
      );

      await t.test(
        "15) Loyalty requestOtp/verifyOtp reject unowned or cross-restaurant billId silently",
        async () => {
          const restOtherId = "99999999-9999-4999-8999-999999999911";
          const otherOutletId = "99999999-9999-4999-8999-999999999912";
          const otherTableId = "99999999-9999-4999-8999-999999999913";
          const otherDinerId = "99999999-9999-4999-8999-999999999914";
          const otherSessId = "99999999-9999-4999-8999-999999999915";
          const otherBillId = "99999999-9999-4999-8999-999999999916";
          const victimBillId = "99999999-9999-4999-8999-999999999917";
          const victimDinerId = "99999999-9999-4999-8999-999999999918";
          const victimSessId = "99999999-9999-4999-8999-999999999919";
          const ownBillId = "99999999-9999-4999-8999-99999999991a";
          const ownSessId = "99999999-9999-4999-8999-99999999991b";

          const adm = await createAdminClient(TEST_DB_URL!);
          try {
            await adm.query(
              `INSERT INTO restaurants (id, slug, name) VALUES ($1, 'other-loy-rest', 'Other Loy Rest')`,
              [restOtherId]
            );
            await adm.query(
              `INSERT INTO outlets (id, restaurant_id, name, gst_rate_bps) VALUES ($1, $2, 'Main', 500)`,
              [otherOutletId, restOtherId]
            );
            await adm.query(
              `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token)
               VALUES ($1, $2, $3, 'T1', 'qr-other-loy-1')`,
              [otherTableId, restOtherId, otherOutletId]
            );
            await adm.query(
              `INSERT INTO primary_diners (id, restaurant_id, phone_hash, phone_last4)
               VALUES ($1, $2, 'hash-other-loy', '3333')`,
              [otherDinerId, restOtherId]
            );
            await adm.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id, status)
               VALUES ($1, $2, $3, '3333', $4, 'closed')`,
              [otherSessId, restOtherId, otherTableId, otherDinerId]
            );
            await adm.query(
              `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
               VALUES ($1, $2, $3, 'paid', 10000, 500, 10500)`,
              [otherBillId, restOtherId, otherSessId]
            );
          } finally {
            await adm.end();
          }

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO primary_diners (id, restaurant_id, phone_hash, phone_last4)
               VALUES ($1, $2, 'hash-victim-loy', '4444')`,
              [victimDinerId, RESTAURANT_ID]
            );
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id, status)
               VALUES ($1, $2, $3, '4444', $4, 'closed')`,
              [victimSessId, RESTAURANT_ID, TABLE_3_ID, victimDinerId]
            );
            await client.query(
              `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
               VALUES ($1, $2, $3, 'paid', 10000, 500, 10500)`,
              [victimBillId, RESTAURANT_ID, victimSessId]
            );
          });

          const sentCodes: string[] = [];
          const loySvc = new LoyaltyService(
            apiPool,
            {
              async sendStaffOtpEmail(payload) {
                sentCodes.push(payload.code);
              },
            },
            "test-otp-secret",
            "test-phone-secret"
          );

          // (b) Different diner using victimBillId -> generic ok, bill_id ignored, victim bill unchanged
          const resVictim = await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110001",
            email: "attacker-loy@example.com",
            purpose: "enroll",
            billId: victimBillId,
            ip: "10.1.0.1",
            userAgent: "ua-att-1",
          });
          assert.equal(resVictim.ok, true);
          await loySvc.verifyOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110001",
            code: sentCodes.pop()!,
            purpose: "enroll",
          });
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const b = await client.query<{ loyalty_offer_outcome: string | null }>(
              `SELECT loyalty_offer_outcome FROM bills WHERE id = $1`,
              [victimBillId]
            );
            assert.equal(b.rows[0]?.loyalty_offer_outcome, null);
          });

          // (c) Different restaurant's billId -> generic ok, bill_id ignored
          const resCrossRest = await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110002",
            email: "attacker-loy2@example.com",
            purpose: "enroll",
            billId: otherBillId,
            ip: "10.1.0.2",
            userAgent: "ua-att-2",
          });
          assert.equal(resCrossRest.ok, true);
          const verifiedCross = await loySvc.verifyOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110002",
            code: sentCodes.pop()!,
            purpose: "enroll",
          });
          assert.equal(verifiedCross.card.ledger[0]?.billId, null);

          // (a) Real owner enrolling with own billId -> linked & outcome set to 'accepted'
          const ownReq = await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110003",
            email: "owner-loy@example.com",
            purpose: "enroll",
            ip: "10.1.0.3",
            userAgent: "ua-own-3",
          });
          assert.equal(ownReq.ok, true);
          const ownPreVerified = await loySvc.verifyOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110003",
            code: sentCodes.pop()!,
            purpose: "enroll",
          });
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            await client.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id, status)
               VALUES ($1, $2, $3, '5555', $4, 'closed')`,
              [ownSessId, RESTAURANT_ID, TABLE_3_ID, ownPreVerified.card.primaryDinerId]
            );
            await client.query(
              `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
               VALUES ($1, $2, $3, 'paid', 10000, 500, 10500)`,
              [ownBillId, RESTAURANT_ID, ownSessId]
            );
            // Verify verifyOtp SQL links owned bill and updates loyalty_offer_outcome
            await client.query(
              `DELETE FROM loyalty_cards WHERE id = $1`,
              [ownPreVerified.card.id]
            );
            await client.query(
              `DELETE FROM otp_challenges WHERE primary_diner_id = $1`,
              [ownPreVerified.card.primaryDinerId]
            );
          });
          await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110003",
            email: "owner-loy@example.com",
            purpose: "enroll",
            billId: ownBillId,
            ip: "10.1.0.4",
            userAgent: "ua-own-4",
          });
          const ownCard = await loySvc.verifyOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110003",
            code: sentCodes.pop()!,
            purpose: "enroll",
          });
          assert.equal(ownCard.card.ledger[0]?.billId, ownBillId);
          await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const b = await client.query<{ loyalty_offer_outcome: string | null }>(
              `SELECT loyalty_offer_outcome FROM bills WHERE id = $1`,
              [ownBillId]
            );
            assert.equal(b.rows[0]?.loyalty_offer_outcome, "accepted");
          });
        }
      );

      await t.test(
        "16) Loyalty redeemReward rejects unowned or cross-restaurant billId with 404",
        async () => {
          const otherBillId = "99999999-9999-4999-8999-999999999916";
          const victimBillId = "99999999-9999-4999-8999-999999999917";
          const ownBillId = "99999999-9999-4999-8999-99999999991a";
          const redCardId = "99999999-9999-4999-8999-999999999921";
          const redDinerId = "99999999-9999-4999-8999-999999999922";

          const loySvc = new LoyaltyService(
            apiPool,
            NOOP_EMAIL_SENDER,
            "test-otp-secret",
            "test-phone-secret"
          );

          const card = await withTenantTransaction(apiPool, RESTAURANT_ID, async (client) => {
            const cardRes = await client.query<{ id: string; primary_diner_id: string }>(
              `SELECT lc.id, lc.primary_diner_id
               FROM loyalty_cards lc
               JOIN bills b ON b.id = $1
               JOIN table_sessions ts ON ts.id = b.table_session_id AND ts.primary_diner_id = lc.primary_diner_id
               LIMIT 1`,
              [ownBillId]
            );
            const row = cardRes.rows[0]!;
            await client.query(`UPDATE loyalty_cards SET stamp_count = 10 WHERE id = $1`, [row.id]);
            void redCardId;
            void redDinerId;
            return row;
          });

          // (b) Using victimBillId (different diner same restaurant) -> 404
          await assert.rejects(
            () =>
              loySvc.redeemReward({
                restaurantId: RESTAURANT_ID,
                loyaltyCardId: card.id,
                billId: victimBillId,
                rewardTier: "5_stamp",
                idempotencyKey: "red-victim-1",
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
          );

          // (c) Using otherBillId (different restaurant) -> 404
          await assert.rejects(
            () =>
              loySvc.redeemReward({
                restaurantId: RESTAURANT_ID,
                loyaltyCardId: card.id,
                billId: otherBillId,
                rewardTier: "5_stamp",
                idempotencyKey: "red-other-rest-1",
              }),
            (err: unknown) => err instanceof LoyaltyServiceError && err.statusCode === 404
          );

          // (a) Real owner succeeds with ownBillId
          const after = await loySvc.redeemReward({
            restaurantId: RESTAURANT_ID,
            loyaltyCardId: card.id,
            billId: ownBillId,
            rewardTier: "5_stamp",
            idempotencyKey: "red-own-1",
          });
          assert.equal(after.stampCount, 5);
        }
      );

      await t.test(
        "17) Loyalty requestOtp access returns identical generic response and never inserts primary_diners for unknown phones",
        async () => {
          const sentEmails: string[] = [];
          const loySvc = new LoyaltyService(
            apiPool,
            {
              async sendStaffOtpEmail(payload) {
                sentEmails.push(payload.to);
              },
            },
            "test-otp-secret",
            "test-phone-secret"
          );

          const beforeCount = await withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
            const r = await c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM primary_diners`);
            return Number(r.rows[0]?.cnt ?? 0);
          });

          const unknownRes = await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9899990001",
            email: "nobody@example.com",
            purpose: "access",
            ip: "10.2.0.1",
            userAgent: "ua-enum-1",
          });

          const afterUnknownCount = await withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
            const r = await c.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM primary_diners`);
            return Number(r.rows[0]?.cnt ?? 0);
          });
          assert.equal(afterUnknownCount, beforeCount, "access OTP must not insert primary_diners");

          const wrongEmailRes = await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110003",
            email: "wrong-email@example.com",
            purpose: "access",
            ip: "10.2.0.2",
            userAgent: "ua-enum-2",
          });

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
            await c.query(
              `UPDATE otp_challenges
               SET created_at = now() - interval '2 minutes'
               WHERE email_normalized = 'owner-loy@example.com'`
            );
          });

          const matchRes = await loySvc.requestOtp({
            restaurantSlug: "scenario-bistro",
            phone: "9811110003",
            email: "owner-loy@example.com",
            purpose: "access",
            ip: "10.2.0.3",
            userAgent: "ua-enum-3",
          });

          assert.deepEqual(unknownRes, wrongEmailRes);
          assert.deepEqual(wrongEmailRes, matchRes);
          assert.deepEqual(sentEmails, ["owner-loy@example.com"]);
        }
      );

      await t.test(
        "18) Checking one allergy-held order keeps a second allergy-held order at the same table blocked",
        async () => {
          const alTableId = "99999999-9999-4999-8999-999999999930";
          const alSessId = "99999999-9999-4999-8999-999999999931";
          const order1Id = "99999999-9999-4999-8999-999999999932";
          const order2Id = "99999999-9999-4999-8999-999999999933";
          const assignedWaiterId = await withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
            const r = await c.query<{ assigned_waiter_id: string }>(
              `SELECT assigned_waiter_id FROM tables WHERE id = $1`,
              [TABLE_1_ID]
            );
            return r.rows[0]!.assigned_waiter_id;
          });

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
            await c.query(
              `INSERT INTO tables (id, restaurant_id, outlet_id, table_number, qr_token, assigned_waiter_id)
               VALUES ($1, $2, $3, 'T-AL1', 'qr-al-test-1', $4)`,
              [alTableId, RESTAURANT_ID, OUTLET_ID, assignedWaiterId]
            );
            await c.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, status, allergy_hold)
               VALUES ($1, $2, $3, '7777', 'active', true)`,
              [alSessId, RESTAURANT_ID, alTableId]
            );
            await c.query(
              `INSERT INTO orders (id, restaurant_id, table_session_id, status, allergy_hold, subtotal_paise, tax_paise, total_paise, idempotency_key)
               VALUES
                 ($1, $3, $4, 'Allergy check pending', true, 10000, 500, 10500, 'al-idem-1'),
                 ($2, $3, $4, 'Allergy check pending', true, 10000, 500, 10500, 'al-idem-2')`,
              [order1Id, order2Id, RESTAURANT_ID, alSessId]
            );
          });

          const ordersSvc = new OrdersService(apiPool, new MenuService(apiPool));
          const checked1 = await ordersSvc.recordAllergyCheckAndAccept(
            RESTAURANT_ID,
            assignedWaiterId,
            order1Id,
            "waiter"
          );
          assert.equal(checked1.status, "Accepted");

          // Second held order MUST remain blocked from acceptOrder
          await assert.rejects(
            () => ordersSvc.acceptOrder(RESTAURANT_ID, assignedWaiterId, order2Id),
            (err: unknown) =>
              err instanceof OrderServiceError &&
              err.statusCode === 409 &&
              err.code === "ALLERGY_CHECK_REQUIRED"
          );
        }
      );

      await t.test(
        "19) stamp_ledger_entries rejects a second earned stamp for the same bill even across different days",
        async () => {
          const dupDinerId = "99999999-9999-4999-8999-999999999941";
          const dupCardId = "99999999-9999-4999-8999-999999999942";
          const dupSessId = "99999999-9999-4999-8999-999999999943";
          const dupBillId = "99999999-9999-4999-8999-999999999944";

          await withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
            await c.query(
              `INSERT INTO primary_diners (id, restaurant_id, phone_hash, phone_last4)
               VALUES ($1, $2, 'hash-dup-bill-earn', '8888')`,
              [dupDinerId, RESTAURANT_ID]
            );
            await c.query(
              `INSERT INTO loyalty_cards (id, restaurant_id, primary_diner_id, verified_email, stamp_count)
               VALUES ($1, $2, $3, 'dup-bill@example.com', 0)`,
              [dupCardId, RESTAURANT_ID, dupDinerId]
            );
            await c.query(
              `INSERT INTO table_sessions (id, restaurant_id, table_id, join_code, primary_diner_id, status)
               VALUES ($1, $2, $3, '8888', $4, 'closed')`,
              [dupSessId, RESTAURANT_ID, TABLE_3_ID, dupDinerId]
            );
            await c.query(
              `INSERT INTO bills (id, restaurant_id, table_session_id, status, subtotal_paise, tax_paise, total_paise)
               VALUES ($1, $2, $3, 'paid', 10000, 500, 10500)`,
              [dupBillId, RESTAURANT_ID, dupSessId]
            );
            // Seed yesterday's earned stamp for dupBillId
            await c.query(
              `INSERT INTO stamp_ledger_entries (restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type)
               VALUES ($1, $2, $3, $4, CURRENT_DATE - 1, 1, 'earn')`,
              [RESTAURANT_ID, dupCardId, dupDinerId, dupBillId]
            );
            await c.query(
              `UPDATE loyalty_cards SET stamp_count = 1 WHERE id = $1`,
              [dupCardId]
            );
          });

          // Attempting a second earned stamp today via issueStampForPaidBill must return issued: false
          const loySvc = new LoyaltyService(
            apiPool,
            NOOP_EMAIL_SENDER,
            "test-otp-secret",
            "test-phone-secret"
          );
          const secondAttempt = await loySvc.issueStampForPaidBill(RESTAURANT_ID, dupBillId);
          assert.equal(secondAttempt.issued, false);

          // Direct INSERT on a different earned_date must fail with unique violation (23505)
          await assert.rejects(
            () =>
              withTenantTransaction(apiPool, RESTAURANT_ID, async (c) => {
                await c.query(
                  `INSERT INTO stamp_ledger_entries (restaurant_id, loyalty_card_id, primary_diner_id, bill_id, earned_date, delta, entry_type)
                   VALUES ($1, $2, $3, $4, CURRENT_DATE + 1, 1, 'earn')`,
                  [RESTAURANT_ID, dupCardId, dupDinerId, dupBillId]
                );
              }),
            (err: unknown) =>
              typeof err === "object" &&
              err !== null &&
              (err as { code?: string }).code === "23505"
          );
        }
      );
    } finally {
      await apiPool.end();
    }
  }
);
