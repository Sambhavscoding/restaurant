import test from "node:test";
import assert from "node:assert/strict";
import { apiFetch, isTimeoutError, RequestTimeoutError } from "./api-fetch.js";

test("apiFetch auto-retries GET reads once on network error", async () => {
  let calls = 0;
  const res = await apiFetch("/api/health", {
    method: "GET",
    retryDelayMs: 5,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("fetch failed");
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  });
  assert.equal(calls, 2);
  assert.equal(res.status, 200);
});

test("apiFetch auto-retries GET reads on timeout", async () => {
  let calls = 0;
  const res = await apiFetch("/api/orders", {
    timeoutMs: 30,
    retryDelayMs: 5,
    fetchImpl: async (_input, init) => {
      calls += 1;
      if (calls === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      return new Response(JSON.stringify({ orders: [] }), { status: 200 });
    },
  });
  assert.equal(calls, 2);
  assert.equal(res.status, 200);
});

test("apiFetch NEVER auto-retries POST writes on timeout", async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await apiFetch("/api/cart/submit", {
        method: "POST",
        timeoutMs: 30,
        retryDelayMs: 5,
        readRetries: 3,
        fetchImpl: async (_input, init) => {
          calls += 1;
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        },
      });
    },
    (err: unknown) => {
      assert.ok(isTimeoutError(err));
      assert.ok(err instanceof RequestTimeoutError);
      return true;
    }
  );
  assert.equal(calls, 1);
});

test("apiFetch NEVER auto-retries POST writes on network error", async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await apiFetch("/api/payments/online", {
        method: "POST",
        retryDelayMs: 5,
        fetchImpl: async () => {
          calls += 1;
          throw new TypeError("network down");
        },
      });
    },
    TypeError
  );
  assert.equal(calls, 1);
});
