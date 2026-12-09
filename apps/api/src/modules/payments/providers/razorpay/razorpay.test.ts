import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { loadApiConfig } from "../../../../config/env.js";
import { RazorpaySandboxAdapter } from "./razorpay.adapter.js";

test("RazorpaySandboxAdapter & loadApiConfig reject live keys in test_only mode", () => {
  assert.throws(() =>
    loadApiConfig({
      NODE_ENV: "test",
      PROTOTYPE_DATA_MODE: "dummy",
      PAYMENT_MODE: "test_only",
      RAZORPAY_KEY_ID: "rzp_live_12345",
    })
  );

  assert.throws(
    () =>
      new RazorpaySandboxAdapter({
        keyId: "rzp_live_12345",
        keySecret: "sec",
        webhookSecret: "whsec",
        flowMode: "checkout",
      })
  );
});

test("RazorpaySandboxAdapter creates checkout/QR attempts, checks status, and verifies raw-body HMAC signatures", async () => {
  const calls: Array<{ url: string; method: string }> = [];
  const adapter = new RazorpaySandboxAdapter({
    keyId: "rzp_test_12345",
    keySecret: "test_secret",
    webhookSecret: "wh_secret",
    flowMode: "dynamic_upi_qr",
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      calls.push({ url: urlStr, method: init?.method ?? "GET" });
      if (init?.method === "POST") {
        return new Response(JSON.stringify({ id: "qr_test_001" }), { status: 200 });
      }
      return new Response(JSON.stringify({ status: "closed", payment_amount: 31500 }), {
        status: 200,
      });
    }) as typeof fetch,
  });

  const created = await adapter.createAttempt({
    billId: "bill-12345678",
    amountPaise: 31500,
    method: "upi",
  });
  assert.equal(created.providerPaymentId, "qr_test_001");
  assert.match(calls[0]!.url, /qr_codes$/);

  const status = await adapter.checkAttemptStatus({
    providerPaymentId: "qr_test_001",
    amountPaise: 31500,
  });
  assert.equal(status.status, "succeeded");
  assert.equal(status.amountPaise, 31500);

  const rawBody = JSON.stringify({ event: "payment.captured", amount: 31500 });
  const validSig = crypto.createHmac("sha256", "wh_secret").update(rawBody).digest("hex");
  assert.equal(adapter.verifyWebhookSignature(rawBody, validSig), true);
  assert.equal(adapter.verifyWebhookSignature(`${rawBody} `, validSig), false);
  assert.equal(adapter.verifyWebhookSignature(rawBody, "wrong"), false);
});
