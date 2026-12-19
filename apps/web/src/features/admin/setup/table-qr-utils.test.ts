import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTableJoinUrl,
  isLocalOrIpBaseUrl,
  resolveQrBaseUrl,
} from "./table-qr-utils.js";

test("resolveQrBaseUrl prefers configured URL, trims spaces/slashes, and falls back to runtime origin", () => {
  assert.equal(
    resolveQrBaseUrl("  https://order.banyanbistro.in/// ", "http://localhost:3000"),
    "https://order.banyanbistro.in"
  );
  assert.equal(
    resolveQrBaseUrl("   ", "http://localhost:3000/"),
    "http://localhost:3000"
  );
  assert.equal(resolveQrBaseUrl(undefined, undefined), "");
});

test("buildTableJoinUrl strips trailing slashes and URL-encodes the table token", () => {
  assert.equal(
    buildTableJoinUrl("https://order.banyanbistro.in/", "tok+with/special=chars"),
    "https://order.banyanbistro.in/join?table=tok%2Bwith%2Fspecial%3Dchars"
  );
  assert.equal(
    buildTableJoinUrl("", "abc_123"),
    "/join?table=abc_123"
  );
});

test("isLocalOrIpBaseUrl flags localhost and IP addresses, and allows public domains", () => {
  assert.equal(isLocalOrIpBaseUrl("http://localhost:3000"), true);
  assert.equal(isLocalOrIpBaseUrl("http://app.localhost:3010"), true);
  assert.equal(isLocalOrIpBaseUrl("http://127.0.0.1:3000"), true);
  assert.equal(isLocalOrIpBaseUrl("http://192.168.1.42:3000"), true);
  assert.equal(isLocalOrIpBaseUrl("http://[::1]:3000"), true);

  assert.equal(isLocalOrIpBaseUrl("https://order.banyanbistro.in"), false);
  assert.equal(isLocalOrIpBaseUrl("https://banyan.restaurant.example"), false);
  assert.equal(isLocalOrIpBaseUrl(""), false);
});
