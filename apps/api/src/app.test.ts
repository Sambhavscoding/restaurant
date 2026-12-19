import test from "node:test";
import assert from "node:assert/strict";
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
