import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { API_PATHS } from "@restaurant/shared";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { hmacOtp } from "../auth/otp-crypto.js";
import { STAFF_SESSION_COOKIE_NAME } from "../middleware/staff-auth.middleware.js";
import { resetSecurityLogWriter, setSecurityLogWriter } from "./security-log.js";

test("SEC-07: LOG_HASH_SECRET is required outside test environment", () => {
  assert.throws(
    () =>
      loadApiConfig({
        NODE_ENV: "development",
        PROTOTYPE_DATA_MODE: "dummy",
        PAYMENT_MODE: "test_only",
      }),
    /LOG_HASH_SECRET is required/
  );
  assert.doesNotThrow(() =>
    loadApiConfig({
      NODE_ENV: "development",
      PROTOTYPE_DATA_MODE: "dummy",
      PAYMENT_MODE: "test_only",
      LOG_HASH_SECRET: "dev-log-hash-secret",
    })
  );
});

test("SEC-07: failed OTP and 403 emit structured JSON logs with no raw email, OTP, token, or cookie", async () => {
  const secretEmail = "secret-user@example.com";
  const wrongOtp = "123456";
  const secretToken = "super-secret-cookie-token-xyz";
  const otpSecret = "test-otp-secret";
  const restId = "11111111-1111-4111-8111-111111111111";
  const staffId = "22222222-2222-4222-8222-222222222222";
  const realCodeHmac = hmacOtp("654321", staffId, otpSecret);

  const mockPool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("FROM otp_challenges")) {
          return {
            rows: [
              {
                id: "ch-1",
                code_hmac: realCodeHmac,
                wrong_attempts: 0,
                expired: false,
              },
            ],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_active_staff_for_login")) {
        return {
          rows: [
            {
              restaurant_id: restId,
              staff_id: staffId,
              email: secretEmail,
              display_name: "Secret Staff",
              role: "waiter",
              is_active: true,
            },
          ],
        };
      }
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        const expected = crypto.createHash("sha256").update(secretToken).digest("hex");
        if (params?.[0] === expected) {
          return {
            rows: [
              {
                session_id: "sess-1",
                restaurant_id: restId,
                staff_id: staffId,
                email: secretEmail,
                display_name: "Secret Staff",
                role: "waiter",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: null,
              },
            ],
          };
        }
      }
      return { rows: [] };
    },
  };

  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
    OTP_HMAC_SECRET: otpSecret,
    LOG_HASH_SECRET: "test-log-secret-123",
  });
  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const captured: string[] = [];
  setSecurityLogWriter((line) => {
    captured.push(line);
  });

  try {
    const otpRes = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_VERIFY_OTP}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ email: secretEmail, code: wrongOtp }),
    });
    assert.equal(otpRes.status, 401);

    const forbiddenRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_REPORTS_DAILY}`, {
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${secretToken}`,
      },
    });
    assert.equal(forbiddenRes.status, 403);
  } finally {
    resetSecurityLogWriter();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const allText = captured.join("");
  assert.ok(!allText.includes(secretEmail), "stdout log must not contain raw email");
  assert.ok(!allText.includes(wrongOtp), "stdout log must not contain raw OTP code");
  assert.ok(!allText.includes("654321"), "stdout log must not contain valid OTP code");
  assert.ok(!allText.includes(secretToken), "stdout log must not contain raw session token");
  assert.ok(!allText.includes(STAFF_SESSION_COOKIE_NAME), "stdout log must not contain cookie name");

  const records = allText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

  const events = new Set(records.map((r) => r.event));
  assert.ok(events.has("otp_verify_failed"), "expected otp_verify_failed log event");
  assert.ok(events.has("access_denied_403"), "expected access_denied_403 log event");

  for (const r of records) {
    assert.equal(typeof r.ts, "string");
    assert.equal(typeof r.requestId, "string");
    assert.equal(typeof r.ipHash, "string");
    assert.equal(typeof r.actorType, "string");
    assert.equal(typeof r.route, "string");
    assert.equal(typeof r.outcome, "string");
  }
});
