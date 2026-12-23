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

test("SEC-07: webhook, csrf, rate_limit, session_invalid, and upload_rejected emit valid PII-free JSON logs", async () => {
  const secretEmail = "admin-log-test@example.com";
  const secretPhone = "9988776655";
  const secretOtp = "445566";
  const adminToken = "admin-secret-session-tok-999999";
  const badToken = "revoked-secret-session-tok-888888";
  const restId = "11111111-1111-4111-8111-111111111111";
  const staffId = "22222222-2222-4222-8222-222222222222";
  const sha = (v: string) => crypto.createHash("sha256").update(v).digest("hex");

  const mockPool = {
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        if (params?.[0] === sha(adminToken)) {
          return {
            rows: [
              {
                session_id: "sess-admin",
                restaurant_id: restId,
                staff_id: staffId,
                email: secretEmail,
                display_name: "Admin",
                role: "admin",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: null,
              },
            ],
          };
        }
        if (params?.[0] === sha(badToken)) {
          return {
            rows: [
              {
                session_id: "sess-revoked",
                restaurant_id: restId,
                staff_id: staffId,
                email: secretEmail,
                display_name: "Admin",
                role: "admin",
                is_active: true,
                expires_at: new Date(Date.now() + 3600_000),
                revoked_at: new Date(),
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
    OTP_HMAC_SECRET: "test-otp-secret",
    LOG_HASH_SECRET: "test-log-secret-456",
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
    // 1. webhook_signature_invalid
    const whRes = await fetch(`${baseUrl}${API_PATHS.PAYMENTS_WEBHOOK}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-razorpay-signature": "bad-sig",
      },
      body: JSON.stringify({ eventId: "e1", phone: secretPhone, email: secretEmail }),
    });
    assert.equal(whRes.status, 401);

    // 2. csrf_rejected
    const csrfRes = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_LOGOUT}`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${adminToken}`,
      },
    });
    assert.equal(csrfRes.status, 403);

    // 3. session_invalid_or_revoked
    const sessRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_REPORTS_DAILY}`, {
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${badToken}`,
      },
    });
    assert.equal(sessRes.status, 401);

    // 4. upload_rejected (unexpected multipart field triggers MulterError)
    const form = new FormData();
    form.append("wrong_field", new Blob(["not a pdf"]), "menu.pdf");
    const uploadRes = await fetch(`${baseUrl}${API_PATHS.ADMIN_MENU_IMPORTS}`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${adminToken}`,
        "X-Requested-With": "fetch",
      },
      body: form,
    });
    assert.equal(uploadRes.status, 400);

    // 5. rate_limited (4th request-otp for same email hits 3/15m per-email cap)
    for (let i = 1; i <= 4; i += 1) {
      const r = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_REQUEST_OTP}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        body: JSON.stringify({
          email: `r-${secretEmail}`,
          phone: secretPhone,
          code: secretOtp,
        }),
      });
      if (i === 4) {
        assert.equal(r.status, 429);
      }
    }
  } finally {
    resetSecurityLogWriter();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const allText = captured.join("");
  for (const forbidden of [
    secretEmail,
    secretPhone,
    secretOtp,
    adminToken,
    badToken,
    STAFF_SESSION_COOKIE_NAME,
  ]) {
    assert.ok(!allText.includes(forbidden), `stdout log leaked sensitive value: ${forbidden}`);
  }

  const lines = allText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  assert.ok(lines.length >= 5, "expected at least 5 JSON log lines");

  const records = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  for (const r of records) {
    assert.equal(typeof r.ts, "string");
    assert.equal(typeof r.event, "string");
    assert.equal(typeof r.requestId, "string");
    assert.equal(typeof r.ipHash, "string");
    assert.equal(typeof r.actorType, "string");
    assert.equal(typeof r.route, "string");
    assert.equal(typeof r.outcome, "string");
  }

  const events = new Set(records.map((r) => r.event));
  for (const required of [
    "webhook_signature_invalid",
    "csrf_rejected",
    "session_invalid_or_revoked",
    "upload_rejected",
    "rate_limited",
  ]) {
    assert.ok(events.has(required), `missing expected security log event: ${required}`);
  }
});
