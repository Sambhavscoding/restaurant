import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createApp } from "./app.js";
import { loadApiConfig } from "./config/env.js";
import type { HealthResponse, PrototypeStatusResponse } from "@restaurant/shared";

test("loadApiConfig rejects silent production environment and test_only in production", () => {
  assert.throws(() => loadApiConfig({ NODE_ENV: "production" }), /Unsupported APP_ENV/);
  assert.throws(
    () => loadApiConfig({ NODE_ENV: "production", PAYMENT_MODE: "test_only" }),
    /Refusing to start in production with PAYMENT_MODE="test_only"/
  );
});

test("loadApiConfig defaults missing or unknown PAYMENT_MODE to disabled and allows gateway", () => {
  assert.throws(
    () => loadApiConfig({ NODE_ENV: "development", PROTOTYPE_DATA_MODE: "live" }),
    /Unsupported PROTOTYPE_DATA_MODE/
  );
  assert.equal(loadApiConfig({ NODE_ENV: "development" }).paymentMode, "disabled");
  assert.equal(loadApiConfig({ NODE_ENV: "development", PAYMENT_MODE: "live" }).paymentMode, "disabled");
  assert.equal(loadApiConfig({ NODE_ENV: "development", PAYMENT_MODE: "typo" }).paymentMode, "disabled");
  assert.equal(loadApiConfig({ NODE_ENV: "development", PAYMENT_MODE: "gateway" }).paymentMode, "gateway");
  assert.equal(loadApiConfig({ NODE_ENV: "development", PAYMENT_MODE: "test_only" }).paymentMode, "test_only");
});

test("GET /health and /api/health return ok without querying Supabase", async () => {
  const config = loadApiConfig({ NODE_ENV: "test", PORT: "4001", PAYMENT_MODE: "test_only" });
  const app = createApp(config);
  const server = app.listen(0, "127.0.0.1");

  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });

  try {
    const { port } = server.address() as AddressInfo;

    for (const path of ["/health", "/api/health"]) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as HealthResponse;
      assert.equal(data.status, "ok");
      assert.equal(data.service, "restaurant-api");
      assert.equal(data.databaseQueried, false);
      assert.equal(data.prototype.dataMode, "dummy");
      assert.equal(data.prototype.paymentMode, "test_only");
    }

    const statusRes = await fetch(`http://127.0.0.1:${port}/api/prototype/status`);
    assert.equal(statusRes.status, 200);
    const statusData = (await statusRes.json()) as PrototypeStatusResponse;
    assert.equal(statusData.dataMode, "dummy");
    assert.equal(statusData.paymentMode, "test_only");
    assert.equal(statusData.gates.paymentGateway, "open_owner_approval");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("SEC-01: API helmet headers and apps/web/vercel.json security headers are configured", async () => {
  const config = loadApiConfig({ NODE_ENV: "test", PORT: "4002", PAYMENT_MODE: "test_only" });
  const app = createApp(config);
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });

  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.equal(res.headers.get("content-security-policy"), "default-src 'none'");
    assert.match(res.headers.get("strict-transport-security") ?? "", /max-age=15552000/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const vercelPath = path.resolve(process.cwd(), "../web/vercel.json");
  const raw = await fs.readFile(vercelPath, "utf8");
  const vercel = JSON.parse(raw) as {
    headers?: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  const globalBlock = vercel.headers?.find((h) => h.source === "/(.*)");
  assert.ok(globalBlock, "vercel.json must define headers for /(.*)");
  const headerMap = new Map(globalBlock.headers.map((h) => [h.key, h.value]));
  assert.equal(headerMap.get("X-Frame-Options"), "DENY");
  assert.equal(headerMap.get("X-Content-Type-Options"), "nosniff");
  assert.equal(headerMap.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(
    headerMap.get("Permissions-Policy"),
    "camera=(), microphone=(), geolocation=()"
  );
  assert.equal(headerMap.get("Strict-Transport-Security"), "max-age=31536000");
  assert.match(
    headerMap.get("Content-Security-Policy-Report-Only") ?? "",
    /default-src 'self'.*frame-ancestors 'none'/
  );
});
