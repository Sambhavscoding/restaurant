import crypto from "node:crypto";
import { PROTOTYPE_MODES } from "@restaurant/shared";
import type {
  GatewayCreateAttemptInput,
  GatewayCreateAttemptResult,
  GatewayStatusCheckInput,
  GatewayStatusCheckResult,
  PaymentGatewayAdapter,
} from "../../payment-gateway.adapter.js";

export interface RazorpaySandboxConfig {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  flowMode: "checkout" | "dynamic_upi_qr";
  paymentMode?: string;
  fetchImpl?: typeof fetch;
}

export class RazorpaySandboxAdapter implements PaymentGatewayAdapter {
  readonly providerName = "razorpay_sandbox";
  private readonly authHeader: string;
  private readonly fetchImpl: typeof fetch;
  private readonly webhookSecret: string;
  private readonly flowMode: "checkout" | "dynamic_upi_qr";

  constructor(config: RazorpaySandboxConfig) {
    const paymentMode = config.paymentMode ?? PROTOTYPE_MODES.PAYMENT_MODE;
    if (paymentMode !== PROTOTYPE_MODES.PAYMENT_MODE) {
      throw new Error(
        `RazorpaySandboxAdapter requires PAYMENT_MODE="${PROTOTYPE_MODES.PAYMENT_MODE}".`
      );
    }
    if (!config.keyId || config.keyId.startsWith("rzp_live_")) {
      throw new Error("RazorpaySandboxAdapter only permits sandbox/test key IDs (never rzp_live_*).");
    }
    if (!config.keySecret || !config.webhookSecret) {
      throw new Error("RazorpaySandboxAdapter requires sandbox keySecret and webhookSecret.");
    }

    this.authHeader = `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`, "utf8").toString("base64")}`;
    this.webhookSecret = config.webhookSecret;
    this.flowMode = config.flowMode;
    this.fetchImpl = config.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  async createAttempt(input: GatewayCreateAttemptInput): Promise<GatewayCreateAttemptResult> {
    const endpoint =
      this.flowMode === "dynamic_upi_qr"
        ? "https://api.razorpay.com/v1/payments/qr_codes"
        : "https://api.razorpay.com/v1/orders";

    const payload =
      this.flowMode === "dynamic_upi_qr"
        ? {
            type: "upi_qr",
            usage: "single_use",
            fixed_amount: true,
            payment_amount: input.amountPaise,
            description: `Bill ${input.billId.slice(0, 8)}`,
          }
        : {
            amount: input.amountPaise,
            currency: "INR",
            receipt: `bill_${input.billId.slice(0, 24)}`,
            notes: { billId: input.billId, method: input.method },
          };

    const res = await this.fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: this.authHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`Razorpay sandbox createAttempt failed (${res.status})`);
    }

    const data = (await res.json()) as { id?: string };
    if (!data.id) {
      throw new Error("Razorpay sandbox response missing id.");
    }

    return {
      providerPaymentId: data.id,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    };
  }

  async checkAttemptStatus(input: GatewayStatusCheckInput): Promise<GatewayStatusCheckResult> {
    const endpoint = input.providerPaymentId.startsWith("qr_")
      ? `https://api.razorpay.com/v1/payments/qr_codes/${encodeURIComponent(input.providerPaymentId)}`
      : `https://api.razorpay.com/v1/orders/${encodeURIComponent(input.providerPaymentId)}`;

    const res = await this.fetchImpl(endpoint, {
      method: "GET",
      headers: {
        Authorization: this.authHeader,
      },
    });

    if (!res.ok) {
      return { status: "pending", amountPaise: input.amountPaise };
    }

    const data = (await res.json()) as {
      status?: string;
      amount?: number;
      payment_amount?: number;
      amount_paid?: number;
    };
    const reportedAmount = Number(data.amount_paid ?? data.payment_amount ?? data.amount ?? input.amountPaise);
    const st = (data.status ?? "").toLowerCase();

    if (st === "paid" || st === "captured" || st === "closed") {
      return { status: "succeeded", amountPaise: reportedAmount };
    }
    if (st === "expired") {
      return { status: "expired", amountPaise: input.amountPaise, failureReason: "Gateway expired" };
    }
    if (st === "failed") {
      return { status: "failed", amountPaise: input.amountPaise, failureReason: "Gateway failed" };
    }

    return { status: "pending", amountPaise: input.amountPaise };
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (!signature || typeof signature !== "string") return false;
    const expected = crypto
      .createHmac("sha256", this.webhookSecret)
      .update(rawBody)
      .digest("hex");
    const a = Buffer.from(signature.trim(), "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
}
