import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { API_PATHS } from "@restaurant/shared";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "./staff-auth.middleware.js";

test("SEC-05: 31st request to staff request-otp from one IP returns 429; 6 distinct emails from one IP all succeed", async () => {
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const mockPool = {
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };

  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 6 distinct staff emails from the same IP can each request a code
    for (let i = 1; i <= 6; i += 1) {
      const res = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_REQUEST_OTP}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        body: JSON.stringify({ email: `staff${i}@example.com` }),
      });
      assert.equal(res.status, 200, `staff email ${i} should succeed`);
    }

    // Remaining requests up to 30 distinct emails from the same IP succeed
    for (let i = 7; i <= 30; i += 1) {
      const res = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_REQUEST_OTP}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        body: JSON.stringify({ email: `staff${i}@example.com` }),
      });
      assert.equal(res.status, 200, `request ${i} should succeed`);
    }

    // 31st request from the same IP returns 429 with Retry-After and generic JSON shape
    const thirtyFirst = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_REQUEST_OTP}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ email: "staff31@example.com" }),
    });
    assert.equal(thirtyFirst.status, 429);
    const retryAfter = thirtyFirst.headers.get("retry-after");
    assert.ok(retryAfter && Number(retryAfter) > 0, "Retry-After header must be present");

    const body = (await thirtyFirst.json()) as { error?: { code?: string; message?: string } };
    assert.equal(body.error?.code, "RATE_LIMITED");
    assert.equal(typeof body.error?.message, "string");
    assert.ok((body.error?.message ?? "").length > 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("SEC-05 shared-IP limits: loyalty phone cap is 5/15m across distinct IPs and session cookies use per-session bucket", async () => {
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const mockPool = {
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };

  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Loyalty OTP request phone cap: 6th request for same phone across distinct X-Forwarded-For IPs -> 429
    for (let i = 1; i <= 5; i += 1) {
      const res = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_REQUEST}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
          "X-Forwarded-For": `203.0.113.${i}`,
        },
        body: JSON.stringify({
          restaurantSlug: "demo",
          phone: "9876543210",
          email: `diner${i}@example.com`,
          purpose: "access",
        }),
      });
      assert.notEqual(res.status, 429, `loyalty phone request ${i} should not be rate-limited`);
    }

    const sixthPhone = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_REQUEST}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        "X-Forwarded-For": "203.0.113.99",
      },
      body: JSON.stringify({
        restaurantSlug: "demo",
        phone: "+91 98765-43210",
        email: "diner6@example.com",
        purpose: "access",
      }),
    });
    assert.equal(sixthPhone.status, 429);
    assert.ok(sixthPhone.headers.get("retry-after"));

    // 2. Request carrying an unvalidated/fake 20-char session cookie stays in global IP bucket (3000)
    const anonRes = await fetch(`${baseUrl}/api/prototype/status`);
    assert.equal(anonRes.headers.get("ratelimit-limit"), "3000");

    const fakeCookieRes = await fetch(`${baseUrl}/api/prototype/status`, {
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=fake-cookie-token-12`,
      },
    });
    assert.equal(fakeCookieRes.headers.get("ratelimit-limit"), "3000");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("SEC-05 validated session bucket: 3001 requests with fake 20-char cookie hit 429 while valid session keeps its own 600 bucket", async () => {
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const validStaffToken = "valid-staff-session-token-123456";
  const fakeCookie = "fake-cookie-12345678"; // 20 chars
  assert.equal(fakeCookie.length, 20);

  const validHash = (await import("../auth/otp-crypto.js")).hashToken(validStaffToken);
  const mockPool = {
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    query: async (sql: string, params?: unknown[]) => {
      if (
        sql.includes("lookup_staff_session_by_token_hash") &&
        params?.[0] === validHash
      ) {
        return {
          rows: [
            {
              session_id: "11111111-1111-4111-8111-111111111111",
              restaurant_id: "22222222-2222-4222-8222-222222222222",
              staff_id: "33333333-3333-4333-8333-333333333333",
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
      return { rows: [] };
    },
  };

  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // 1. Valid session gets its own per-session bucket (limit 600)
    const validFirst = await fetch(`${baseUrl}/api/prototype/status`, {
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${validStaffToken}`,
        "X-Forwarded-For": "198.51.100.77",
      },
    });
    assert.equal(validFirst.status, 200);
    assert.equal(validFirst.headers.get("ratelimit-limit"), "600");

    // 2. 3000 anonymous requests with a fake 20-char cookie from same IP stay in per-IP bucket
    const headers = {
      Cookie: `${STAFF_SESSION_COOKIE_NAME}=${fakeCookie}`,
      "X-Forwarded-For": "198.51.100.77",
    };
    const batchSize = 100;
    for (let sent = 0; sent < 3000; sent += batchSize) {
      const results = await Promise.all(
        Array.from({ length: batchSize }, () =>
          fetch(`${baseUrl}/api/prototype/status`, { headers })
        )
      );
      for (const res of results) {
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("ratelimit-limit"), "3000");
      }
    }

    // 3. The 3001st fake-cookie request gets 429
    const overflow = await fetch(`${baseUrl}/api/prototype/status`, { headers });
    assert.equal(overflow.status, 429);
    assert.ok(overflow.headers.get("retry-after"));

    // 4. The validated session on the SAME IP is unaffected by the exhausted IP bucket
    const validAfter = await fetch(`${baseUrl}/api/prototype/status`, {
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=${validStaffToken}`,
        "X-Forwarded-For": "198.51.100.77",
      },
    });
    assert.equal(validAfter.status, 200);
    assert.equal(validAfter.headers.get("ratelimit-limit"), "600");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("loyalty OTP phone limiters are split: 1 request + 5 wrong verifies hit challenge lockout without 429, 6th request gets 429, 11th verify gets 429", async () => {
  const { hmacOtp } = await import("../auth/otp-crypto.js");
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });

  const restId = "22222222-2222-4222-8222-222222222222";
  const dinerId = "33333333-3333-4333-8333-333333333333";
  const challengeId = "44444444-4444-4444-8444-444444444444";
  let wrongAttempts = 0;
  let invalidated = false;
  const otpSecret = config.otpHmacSecret ?? "test-only-hmac-secret-do-not-use-in-prod";
  const realCodeHmac = hmacOtp("654321", dinerId, otpSecret);

  const mockClient = {
    query: async (sql: string) => {
      if (sql.includes("FROM primary_diners WHERE phone_hash")) {
        return { rows: [{ id: dinerId }] };
      }
      if (sql.includes("FROM otp_challenges") && sql.includes("FOR UPDATE")) {
        if (invalidated) return { rows: [] };
        return {
          rows: [
            {
              id: challengeId,
              email_normalized: "diner@example.com",
              code_hmac: realCodeHmac,
              wrong_attempts: wrongAttempts,
              expires_at: new Date(Date.now() + 10 * 60_000),
              bill_id: null,
            },
          ],
        };
      }
      if (sql.includes("UPDATE otp_challenges") && sql.includes("wrong_attempts")) {
        wrongAttempts += 1;
        if (wrongAttempts >= 5) {
          invalidated = true;
        }
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => {},
  };

  const mockPool = {
    connect: async () => mockClient,
    query: async (sql: string) => {
      if (sql.includes("lookup_restaurant_by_slug")) {
        return { rows: [{ restaurant_id: restId, restaurant_name: "Demo" }] };
      }
      return { rows: [] };
    },
  };

  const app = createApp(config, { pool: mockPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    // (a) 1 request followed by 5 wrong verifies on same phone -> NOT 429, challenge locks at 5
    const req1 = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_REQUEST}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        "X-Forwarded-For": "203.0.113.50",
      },
      body: JSON.stringify({
        restaurantSlug: "demo",
        phone: "9876543210",
        email: "diner@example.com",
        purpose: "access",
      }),
    });
    assert.equal(req1.status, 200);

    for (let i = 1; i <= 5; i += 1) {
      const verifyRes = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_VERIFY}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
          "X-Forwarded-For": "203.0.113.50",
        },
        body: JSON.stringify({
          restaurantSlug: "demo",
          phone: "9876543210",
          code: "000000",
          purpose: "access",
        }),
      });
      assert.equal(verifyRes.status, 401, `wrong verify #${i} must be 401 (not 429)`);
    }
    assert.equal(wrongAttempts, 5);
    assert.equal(invalidated, true);

    // (b) 6th OTP request for same phone within window -> 429
    for (let i = 2; i <= 5; i += 1) {
      const r = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_REQUEST}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
          "X-Forwarded-For": `203.0.113.${50 + i}`,
        },
        body: JSON.stringify({
          restaurantSlug: "demo",
          phone: "9876543210",
          email: "diner@example.com",
          purpose: "access",
        }),
      });
      assert.notEqual(r.status, 429, `loyalty request #${i} should not hit 429`);
    }
    const sixthReq = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_REQUEST}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        "X-Forwarded-For": "203.0.113.90",
      },
      body: JSON.stringify({
        restaurantSlug: "demo",
        phone: "+91 98765-43210",
        email: "diner@example.com",
        purpose: "access",
      }),
    });
    assert.equal(sixthReq.status, 429);

    // (c) Verify bucket allows 10 total; 11th verify gets 429
    for (let i = 6; i <= 10; i += 1) {
      const v = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_VERIFY}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
          "X-Forwarded-For": `203.0.113.${100 + i}`,
        },
        body: JSON.stringify({
          restaurantSlug: "demo",
          phone: "9876543210",
          code: "000000",
          purpose: "access",
        }),
      });
      assert.notEqual(v.status, 429, `loyalty verify #${i} should not hit 429`);
    }
    const eleventhVerify = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_VERIFY}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        "X-Forwarded-For": "203.0.113.199",
      },
      body: JSON.stringify({
        restaurantSlug: "demo",
        phone: "+91 98765-43210",
        code: "000000",
        purpose: "access",
      }),
    });
    assert.equal(eleventhVerify.status, 429);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
