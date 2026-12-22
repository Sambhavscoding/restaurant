import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { API_PATHS } from "@restaurant/shared";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "./staff-auth.middleware.js";

test("SEC-05: 6th request to staff request-otp within window returns 429 with Retry-After and generic JSON shape", async () => {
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
    // Use distinct emails so we specifically exercise the 5/15m per-IP cap
    for (let i = 1; i <= 5; i += 1) {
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

    const sixth = await fetch(`${baseUrl}${API_PATHS.STAFF_AUTH_REQUEST_OTP}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ email: "staff6@example.com" }),
    });
    assert.equal(sixth.status, 429);
    const retryAfter = sixth.headers.get("retry-after");
    assert.ok(retryAfter && Number(retryAfter) > 0, "Retry-After header must be present");

    const body = (await sixth.json()) as { error?: { code?: string; message?: string } };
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
    // 1. Loyalty OTP phone cap: 6th request for same phone across distinct X-Forwarded-For IPs -> 429
    for (let i = 1; i <= 5; i += 1) {
      const res = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_VERIFY}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
          "X-Forwarded-For": `203.0.113.${i}`,
        },
        body: JSON.stringify({
          restaurantSlug: "demo",
          phone: "9876543210",
          code: "000000",
        }),
      });
      assert.notEqual(res.status, 429, `loyalty phone request ${i} should not be rate-limited`);
    }

    const sixthPhone = await fetch(`${baseUrl}${API_PATHS.LOYALTY_OTP_VERIFY}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
        "X-Forwarded-For": "203.0.113.99",
      },
      body: JSON.stringify({
        restaurantSlug: "demo",
        phone: "+91 98765-43210",
        code: "000000",
      }),
    });
    assert.equal(sixthPhone.status, 429);
    assert.ok(sixthPhone.headers.get("retry-after"));

    // 2. Request carrying valid-looking session cookie uses per-session bucket (limit 600), not global IP bucket (limit 3000)
    const anonRes = await fetch(`${baseUrl}/api/prototype/status`);
    assert.equal(anonRes.headers.get("ratelimit-limit"), "3000");

    const sessRes = await fetch(`${baseUrl}/api/prototype/status`, {
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=valid-looking-session-token-123456`,
      },
    });
    assert.equal(sessRes.headers.get("ratelimit-limit"), "600");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
