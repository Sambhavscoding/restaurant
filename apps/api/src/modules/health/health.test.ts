import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import type { HealthResponse } from "@restaurant/shared";

test("GET /health and /api/health query the database when pool is configured (ok)", async () => {
  const config = loadApiConfig({ NODE_ENV: "test", PORT: "4011", PAYMENT_MODE: "test_only" });
  let queries = 0;
  const fakePool = {
    connect: async () => {
      throw new Error("not used");
    },
    query: async (sql: string) => {
      if (sql === "SELECT 1") {
        queries += 1;
        return { rows: [{ "?column?": 1 }] };
      }
      return { rows: [] };
    },
  };
  const app = createApp(config, { pool: fakePool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });

  try {
    const { port } = server.address() as AddressInfo;
    for (const p of ["/health", "/api/health"]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as HealthResponse;
      assert.equal(data.status, "ok");
      assert.equal(data.databaseQueried, true);
      assert.equal(data.database, "ok");
    }
    assert.equal(queries, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("GET /health returns 503 when database check fails", async () => {
  const config = loadApiConfig({ NODE_ENV: "test", PORT: "4012", PAYMENT_MODE: "test_only" });
  const failingPool = {
    connect: async () => {
      throw new Error("not used");
    },
    query: async (sql: string) => {
      if (sql === "SELECT 1") {
        throw new Error("connection refused");
      }
      return { rows: [] };
    },
  };
  const app = createApp(config, { pool: failingPool as never });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });

  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 503);
    const data = (await res.json()) as HealthResponse;
    assert.equal(data.status, "error");
    assert.equal(data.databaseQueried, true);
    assert.equal(data.database, "error");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
