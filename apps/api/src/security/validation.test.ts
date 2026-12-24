import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { API_PATHS } from "@restaurant/shared";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { hashToken } from "../auth/otp-crypto.js";
import { hashOpaqueToken } from "../modules/guest-sessions/guest-crypto.js";
import { STAFF_SESSION_COOKIE_NAME } from "../middleware/staff-auth.middleware.js";
import { GUEST_SESSION_COOKIE_NAME } from "../middleware/guest-auth.middleware.js";

const VALID_UUID = "11111111-1111-4111-8111-111111111111";
const RESTAURANT_UUID = "22222222-2222-4222-8222-222222222222";
const STAFF_UUID = "33333333-3333-4333-8333-333333333333";
const TABLE_UUID = "44444444-4444-4444-8444-444444444444";
const TABLE_SESSION_UUID = "55555555-5555-4555-8555-555555555555";
const STAFF_TOKEN = "valid-staff-token-for-validation-test";
const GUEST_TOKEN = "valid-guest-token-for-validation-test";

function createTestServer() {
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const staffHash = hashToken(STAFF_TOKEN);
  const guestHash = hashOpaqueToken(GUEST_TOKEN);
  const mockPool = {
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_staff_session_by_token_hash") && params?.[0] === staffHash) {
        return {
          rows: [
            {
              session_id: VALID_UUID,
              restaurant_id: RESTAURANT_UUID,
              staff_id: STAFF_UUID,
              email: "admin@example.com",
              display_name: "Admin",
              role: "admin",
              is_active: true,
              expires_at: new Date(Date.now() + 60 * 60 * 1000),
              revoked_at: null,
            },
          ],
        };
      }
      if (sql.includes("lookup_guest_session_by_token_hash") && params?.[0] === guestHash) {
        return {
          rows: [
            {
              restaurant_id: RESTAURANT_UUID,
              table_session_id: TABLE_SESSION_UUID,
              table_id: TABLE_UUID,
              table_number: "1",
              session_status: "active",
              primary_diner_id: VALID_UUID,
              controller_revoked_at: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const app = createApp(config, { pool: mockPool as never });
  return app;
}

test("SEC-14: runtime validation rejects wrong type, oversize, and missing fields with 400 VALIDATION_ERROR without echoing input", async () => {
  const app = createTestServer();
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const staffCookie = `${STAFF_SESSION_COOKIE_NAME}=${STAFF_TOKEN}`;
  const guestCookie = `${GUEST_SESSION_COOKIE_NAME}=${GUEST_TOKEN}`;

  async function postJson(
    path: string,
    body: unknown,
    opts: { cookie?: string; ip?: string; method?: "POST" | "PATCH" | "DELETE" } = {}
  ) {
    const res = await fetch(`${baseUrl}${path}`, {
      method: opts.method ?? "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        ...(opts.cookie ? { Cookie: opts.cookie } : {}),
        ...(opts.ip ? { "X-Forwarded-For": opts.ip } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const json = JSON.parse(text) as {
      error?: { code?: string; message?: string; fields?: string[] };
    };
    return { status: res.status, text, json };
  }

  function assertValidationError(
    res: { status: number; text: string; json: { error?: { code?: string; fields?: string[] } } },
    label: string,
    secretSentinel?: string
  ) {
    assert.equal(res.status, 400, `${label}: expected 400, got ${res.status} (${res.text})`);
    assert.equal(res.json.error?.code, "VALIDATION_ERROR", `${label}: expected VALIDATION_ERROR`);
    assert.ok(
      Array.isArray(res.json.error?.fields) && res.json.error!.fields!.length > 0,
      `${label}: expected non-empty fields list`
    );
    if (secretSentinel) {
      assert.equal(
        res.text.includes(secretSentinel),
        false,
        `${label}: error response must not echo input`
      );
    }
  }

  try {
    // 1. Staff auth request-otp & verify-otp
    assertValidationError(
      await postJson(API_PATHS.STAFF_AUTH_REQUEST_OTP, { email: { nested: "bad" } }, { ip: "198.51.100.1" }),
      "staff request-otp wrong type"
    );
    const bigEmail = "A".repeat(300) + "@example.com";
    assertValidationError(
      await postJson(API_PATHS.STAFF_AUTH_REQUEST_OTP, { email: bigEmail }, { ip: "198.51.100.2" }),
      "staff request-otp oversize",
      "A".repeat(50)
    );
    assertValidationError(
      await postJson(API_PATHS.STAFF_AUTH_VERIFY_OTP, { email: "a@example.com" }, { ip: "198.51.100.3" }),
      "staff verify-otp missing code"
    );

    // 2. Loyalty OTP / redeem / ratings / offer-response
    assertValidationError(
      await postJson(API_PATHS.LOYALTY_OTP_REQUEST, { restaurantSlug: "demo", phone: ["bad"], email: "a@b.com" }, { ip: "198.51.100.4" }),
      "loyalty otp request wrong type"
    );
    assertValidationError(
      await postJson(API_PATHS.LOYALTY_OTP_VERIFY, { restaurantSlug: "demo", phone: "9".repeat(50), code: "123456" }, { ip: "198.51.100.5" }),
      "loyalty otp verify oversize",
      "9".repeat(30)
    );
    assertValidationError(
      await postJson(API_PATHS.LOYALTY_REDEEM, { billId: "not-a-uuid", rewardTier: "5_stamp", idempotencyKey: "k1" }),
      "loyalty redeem invalid uuid"
    );
    assertValidationError(
      await postJson(API_PATHS.LOYALTY_RATINGS, { billId: VALID_UUID, score: 6 }, { cookie: guestCookie }),
      "loyalty ratings out of range"
    );
    assertValidationError(
      await postJson(API_PATHS.LOYALTY_OFFER_RESPONSE, { billId: VALID_UUID }, { cookie: guestCookie }),
      "loyalty offer-response missing outcome"
    );

    // 3. Payments
    assertValidationError(
      await postJson(API_PATHS.PAYMENTS_CASH_INTENT, {}, { cookie: guestCookie }),
      "payments cash-intent missing idempotencyKey"
    );
    assertValidationError(
      await postJson(API_PATHS.PAYMENTS_ONLINE, { method: "crypto", amountPaise: 100, idempotencyKey: "k1" }, { cookie: guestCookie }),
      "payments online invalid enum"
    );
    assertValidationError(
      await postJson(`${API_PATHS.PAYMENTS_CASH_COLLECTED}/not-uuid/cash-collected`, {}, { cookie: staffCookie }),
      "payments cash-collected invalid billId param"
    );
    assertValidationError(
      await postJson(`${API_PATHS.BILLING_ADMIN}/${VALID_UUID}/pay-cash`, { idempotencyKey: 12345 }, { cookie: staffCookie }),
      "payments pay-cash wrong type"
    );

    // 4. Guest join
    assertValidationError(
      await postJson(API_PATHS.GUEST_JOIN, { qrToken: "qr", code: 1234, phone: "9876543210" }, { ip: "198.51.100.6" }),
      "guest join wrong type"
    );
    assertValidationError(
      await postJson(API_PATHS.GUEST_JOIN, { qrToken: "q".repeat(300), code: "1234", phone: "9876543210" }, { ip: "198.51.100.7" }),
      "guest join oversize qrToken",
      "q".repeat(50)
    );
    assertValidationError(
      await postJson(API_PATHS.GUEST_JOIN, { qrToken: "qr" }, { ip: "198.51.100.8" }),
      "guest join missing fields"
    );

    // 5. Cart add / update / proposals / submit
    assertValidationError(
      await postJson(API_PATHS.CART_ITEMS, { menuItemId: "bad", quantity: 1, expectedVersion: 0 }, { cookie: guestCookie }),
      "cart add invalid uuid"
    );
    assertValidationError(
      await postJson(`${API_PATHS.CART_ITEMS}/${VALID_UUID}`, { quantity: 100, expectedVersion: 0 }, { cookie: guestCookie, method: "PATCH" }),
      "cart update oversize quantity"
    );
    assertValidationError(
      await postJson(`${API_PATHS.CART_ITEMS}/not-a-uuid`, {}, { cookie: guestCookie, method: "DELETE" }),
      "cart delete invalid uuid"
    );
    assertValidationError(
      await postJson(`${API_PATHS.CART_ITEMS}/${VALID_UUID}?expectedVersion=abc`, {}, { cookie: guestCookie, method: "DELETE" }),
      "cart delete invalid query expectedVersion"
    );
    assertValidationError(
      await postJson(`${API_PATHS.CART_ITEMS}/${VALID_UUID}`, { expectedVersion: -1 }, { cookie: guestCookie, method: "DELETE" }),
      "cart delete invalid body expectedVersion"
    );
    assertValidationError(
      await postJson(`${API_PATHS.WAITER_TABLES}/not-a-uuid/cart/items/${VALID_UUID}`, {}, { cookie: staffCookie, method: "DELETE" }),
      "waiter cart delete invalid tableId"
    );
    assertValidationError(
      await postJson(`${API_PATHS.WAITER_TABLES}/${TABLE_UUID}/cart/items/not-a-uuid`, {}, { cookie: staffCookie, method: "DELETE" }),
      "waiter cart delete invalid cartItemId"
    );
    assertValidationError(
      await postJson(`${API_PATHS.WAITER_TABLES}/${TABLE_UUID}/cart/items/${VALID_UUID}?expectedVersion=abc`, {}, { cookie: staffCookie, method: "DELETE" }),
      "waiter cart delete invalid query expectedVersion"
    );
    assertValidationError(
      await postJson(`${API_PATHS.WAITER_TABLES}/${TABLE_UUID}/cart/items/${VALID_UUID}`, { expectedVersion: -1 }, { cookie: staffCookie, method: "DELETE" }),
      "waiter cart delete invalid body expectedVersion"
    );
    assertValidationError(
      await postJson(API_PATHS.CART_PROPOSALS, { baseCartVersion: 0, operations: [] }, { cookie: guestCookie }),
      "cart proposals empty array"
    );
    assertValidationError(
      await postJson(API_PATHS.CART_SUBMIT, { expectedVersion: 0 }, { cookie: guestCookie }),
      "cart submit missing idempotencyKey"
    );

    // 6. AI chat
    assertValidationError(
      await postJson(API_PATHS.AI_CHAT, { message: { obj: true }, language: "en", baseCartVersion: 0 }, { cookie: guestCookie }),
      "ai chat wrong type"
    );
    assertValidationError(
      await postJson(API_PATHS.AI_CHAT, { message: "x".repeat(2500), language: "en", baseCartVersion: 0 }, { cookie: guestCookie }),
      "ai chat oversize message",
      "x".repeat(50)
    );
    assertValidationError(
      await postJson(API_PATHS.AI_CHAT, { language: "en", baseCartVersion: 0 }, { cookie: guestCookie }),
      "ai chat missing message"
    );

    // 7. Menu-import publish & retry
    assertValidationError(
      await postJson(`${API_PATHS.ADMIN_MENU_IMPORTS}/not-uuid/retry`, {}, { cookie: staffCookie }),
      "menu-import retry invalid uuid"
    );
    assertValidationError(
      await postJson(`${API_PATHS.ADMIN_MENU_IMPORTS}/${VALID_UUID}/publish`, { items: [] }, { cookie: staffCookie }),
      "menu-import publish empty items"
    );
    assertValidationError(
      await postJson(`${API_PATHS.ADMIN_MENU_IMPORTS}/${VALID_UUID}/publish`, { items: [{ draftId: 123 }] }, { cookie: staffCookie }),
      "menu-import publish wrong item type"
    );

    // 8. Order item add / update
    assertValidationError(
      await postJson(`${API_PATHS.ORDERS_GUEST}/${VALID_UUID}/items`, { menuItemId: "bad", quantity: 1 }, { cookie: staffCookie }),
      "order add item invalid uuid"
    );
    assertValidationError(
      await postJson(`${API_PATHS.ORDERS_GUEST}/${VALID_UUID}/items/${VALID_UUID}`, { quantity: "two" }, { cookie: staffCookie, method: "PATCH" }),
      "order update item wrong type"
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
