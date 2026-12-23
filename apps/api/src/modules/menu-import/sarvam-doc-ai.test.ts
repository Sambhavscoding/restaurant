import test from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import {
  extractMarkdownFromZip,
  SarvamDocAiError,
} from "./sarvam-doc-ai.client.js";

test("SEC-06: extractMarkdownFromZip accepts valid .md archive", () => {
  const zip = zipSync({
    "page1.md": strToU8("# Menu\n- Paneer Tikka 250"),
    "ignored.bin": new Uint8Array([1, 2, 3, 4]),
  });
  const md = extractMarkdownFromZip(zip);
  assert.match(md, /Paneer Tikka/);
});

test("SEC-06: extractMarkdownFromZip rejects archive with more than 50 entries", () => {
  const entries: Record<string, Uint8Array> = {};
  for (let i = 1; i <= 51; i += 1) {
    entries[`page${i}.md`] = strToU8(`page ${i}`);
  }
  const zip = zipSync(entries);
  assert.throws(
    () => extractMarkdownFromZip(zip),
    (err: unknown) =>
      err instanceof SarvamDocAiError &&
      err.code === "MALFORMED_RESPONSE" &&
      /50 entries/i.test(err.message)
  );
});

test("SEC-06: extractMarkdownFromZip rejects archive exceeding 10 MiB uncompressed", () => {
  // Highly compressible buffer: small zip, declared uncompressed > 10 MiB
  const big = new Uint8Array(10 * 1024 * 1024 + 1024);
  const zip = zipSync({ "menu.md": big }, { level: 9 });
  assert.ok(zip.byteLength < 100_000, "test zip should be small on wire");
  assert.throws(
    () => extractMarkdownFromZip(zip),
    (err: unknown) =>
      err instanceof SarvamDocAiError &&
      err.code === "MALFORMED_RESPONSE" &&
      /10 MiB/i.test(err.message)
  );
});

test("SEC-06: extractMarkdownFromZip allows safe nested paths and rejects traversal/absolute/backslash names", () => {
  const safeNestedZip = zipSync({
    "output/menu.md": strToU8("# Nested Menu\n- Dal Makhani 160"),
  });
  assert.match(extractMarkdownFromZip(safeNestedZip), /Dal Makhani/);

  const traversalZip = zipSync({
    "../evil.md": strToU8("bad"),
  });
  assert.throws(
    () => extractMarkdownFromZip(traversalZip),
    (err: unknown) =>
      err instanceof SarvamDocAiError &&
      err.code === "MALFORMED_RESPONSE" &&
      /path characters/i.test(err.message)
  );

  const nestedTraversalZip = zipSync({
    "output/../evil.md": strToU8("bad"),
  });
  assert.throws(
    () => extractMarkdownFromZip(nestedTraversalZip),
    (err: unknown) =>
      err instanceof SarvamDocAiError &&
      err.code === "MALFORMED_RESPONSE" &&
      /path characters/i.test(err.message)
  );

  const absZip = zipSync({
    "/abs/menu.md": strToU8("abs"),
  });
  assert.throws(
    () => extractMarkdownFromZip(absZip),
    (err: unknown) =>
      err instanceof SarvamDocAiError &&
      err.code === "MALFORMED_RESPONSE" &&
      /path characters/i.test(err.message)
  );

  const backslashZip = zipSync({
    "sub\\menu.md": strToU8("backslash"),
  });
  assert.throws(
    () => extractMarkdownFromZip(backslashZip),
    (err: unknown) =>
      err instanceof SarvamDocAiError &&
      err.code === "MALFORMED_RESPONSE" &&
      /path characters/i.test(err.message)
  );
});
