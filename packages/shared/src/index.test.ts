import test from "node:test";
import assert from "node:assert/strict";
import { API_PATHS, PROTOTYPE_MODES } from "./index.js";

test("prototype modes enforce dummy data and test-only payments", () => {
  assert.equal(PROTOTYPE_MODES.DATA_MODE, "dummy");
  assert.equal(PROTOTYPE_MODES.PAYMENT_MODE, "test_only");
  assert.equal(PROTOTYPE_MODES.DEPLOYMENT_TARGET, "prototype_vercel_render");
});

test("API paths are rooted under /api for Vercel rewrite compatibility", () => {
  assert.equal(API_PATHS.HEALTH, "/api/health");
  assert.equal(API_PATHS.PROTOTYPE_STATUS, "/api/prototype/status");
});
