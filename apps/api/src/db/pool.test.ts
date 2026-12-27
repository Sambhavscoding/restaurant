import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { attachPoolErrorHandler } from "./pool.js";

test("attachPoolErrorHandler logs sanitized error message and does not crash", () => {
  const fakePool = new EventEmitter();
  const logged: string[] = [];

  attachPoolErrorHandler(fakePool as never, (msg) => logged.push(msg));

  assert.doesNotThrow(() => {
    fakePool.emit(
      "error",
      new Error("connection terminated for postgres://admin:supersecret@db.example.com:5432/app password=topsecret")
    );
  });

  assert.equal(logged.length, 1);
  assert.ok(logged[0]!.includes("Unexpected idle client error"));
  assert.ok(logged[0]!.includes("[redacted-db-url]"));
  assert.equal(logged[0]!.includes("supersecret"), false);
  assert.equal(logged[0]!.includes("topsecret"), false);
  assert.equal(logged[0]!.includes("db.example.com"), false);
});
