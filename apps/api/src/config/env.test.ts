import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { loadApiConfig } from "./env.js";
import { createApp } from "../app.js";

test("TRUST_PROXY_HOPS defaults to 1, validates bounds, and DEBUG_PROXY_HEADERS defaults to false", () => {
  const defaultCfg = loadApiConfig({ NODE_ENV: "test" });
  assert.equal(defaultCfg.trustProxyHops, 1);
  assert.equal(defaultCfg.debugProxyHeaders, false);

  const customCfg = loadApiConfig({
    NODE_ENV: "test",
    TRUST_PROXY_HOPS: "2",
    DEBUG_PROXY_HEADERS: "true",
  });
  assert.equal(customCfg.trustProxyHops, 2);
  assert.equal(customCfg.debugProxyHeaders, true);

  assert.throws(() => loadApiConfig({ NODE_ENV: "test", TRUST_PROXY_HOPS: "-1" }));
  assert.throws(() => loadApiConfig({ NODE_ENV: "test", TRUST_PROXY_HOPS: "abc" }));
  assert.throws(() => loadApiConfig({ NODE_ENV: "test", TRUST_PROXY_HOPS: "99" }));
});

test("app respects TRUST_PROXY_HOPS and logs req.ip + X-Forwarded-For only when DEBUG_PROXY_HEADERS is true", async () => {
  const logs: string[] = [];
  const origInfo = console.info;
  console.info = (...args: unknown[]) => logs.push(args.map(String).join(" "));

  try {
    const offApp = createApp(loadApiConfig({ NODE_ENV: "test", TRUST_PROXY_HOPS: "2" }));
    assert.equal(offApp.get("trust proxy"), 2);
    const offServer = offApp.listen(0, "127.0.0.1");
    await new Promise<void>((r) => offServer.once("listening", () => r()));
    try {
      const { port } = offServer.address() as AddressInfo;
      await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "X-Forwarded-For": "203.0.113.10, 198.51.100.2" },
      });
      assert.equal(logs.some((l) => l.includes("debug_proxy_headers")), false);
    } finally {
      await new Promise<void>((r) => offServer.close(() => r()));
    }

    const onApp = createApp(
      loadApiConfig({
        NODE_ENV: "test",
        TRUST_PROXY_HOPS: "2",
        DEBUG_PROXY_HEADERS: "true",
      })
    );
    const onServer = onApp.listen(0, "127.0.0.1");
    await new Promise<void>((r) => onServer.once("listening", () => r()));
    try {
      const { port } = onServer.address() as AddressInfo;
      await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "X-Forwarded-For": "203.0.113.10, 198.51.100.2" },
      });
      const entry = logs.find((l) => l.includes("debug_proxy_headers"));
      assert.ok(entry);
      const parsed = JSON.parse(entry) as { ip: string; xForwardedFor: string; trustProxyHops: number };
      assert.equal(parsed.ip, "203.0.113.10");
      assert.equal(parsed.xForwardedFor, "203.0.113.10, 198.51.100.2");
      assert.equal(parsed.trustProxyHops, 2);
    } finally {
      await new Promise<void>((r) => onServer.close(() => r()));
    }
  } finally {
    console.info = origInfo;
  }
});
