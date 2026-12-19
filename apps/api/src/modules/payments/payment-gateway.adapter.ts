import crypto from "node:crypto";
import { PROTOTYPE_MODES } from "@restaurant/shared";

export interface GatewayCreateAttemptInput {
  billId: string;
  amountPaise: number;
  method: "upi" | "card";
}

export interface GatewayCreateAttemptResult {
  providerPaymentId: string;
  expiresAt: Date;
}

export interface GatewayStatusCheckInput {
  providerPaymentId: string;
  amountPaise: number;
  simulatedOutcome?: "succeeded" | "failed" | "expired";
}

export interface GatewayStatusCheckResult {
  status: "pending" | "succeeded" | "failed" | "expired";
  amountPaise: number;
  failureReason?: string;
}

export interface PaymentGatewayAdapter {
  readonly providerName: string;
  createAttempt(input: GatewayCreateAttemptInput): Promise<GatewayCreateAttemptResult>;
  checkAttemptStatus(input: GatewayStatusCheckInput): Promise<GatewayStatusCheckResult>;
  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean;
}

export const TEST_SIMULATOR_WEBHOOK_SECRET = "test-only-payment-webhook-secret";

export class TestPaymentSimulatorAdapter implements PaymentGatewayAdapter {
  readonly providerName = "test_simulator";

  constructor(
    paymentMode: string = PROTOTYPE_MODES.PAYMENT_MODE,
    private readonly webhookSecret: string = TEST_SIMULATOR_WEBHOOK_SECRET,
    environment: string = "test"
  ) {
    if (environment === "production") {
      throw new Error("TestPaymentSimulatorAdapter cannot be enabled in production.");
    }
    if (paymentMode !== PROTOTYPE_MODES.PAYMENT_MODE) {
      throw new Error(
        `TestPaymentSimulatorAdapter requires PAYMENT_MODE="${PROTOTYPE_MODES.PAYMENT_MODE}".`
      );
    }
  }

  async createAttempt(input: GatewayCreateAttemptInput): Promise<GatewayCreateAttemptResult> {
    return {
      providerPaymentId: `sim_${input.method}_${crypto.randomUUID()}`,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    };
  }

  async checkAttemptStatus(input: GatewayStatusCheckInput): Promise<GatewayStatusCheckResult> {
    if (input.simulatedOutcome === "succeeded") {
      return { status: "succeeded", amountPaise: input.amountPaise };
    }
    if (input.simulatedOutcome === "failed") {
      return {
        status: "failed",
        amountPaise: input.amountPaise,
        failureReason: "Simulated payment declined",
      };
    }
    if (input.simulatedOutcome === "expired") {
      return {
        status: "expired",
        amountPaise: input.amountPaise,
        failureReason: "Simulated payment expired",
      };
    }
    return { status: "pending", amountPaise: input.amountPaise };
  }

  signWebhookPayload(rawBody: Buffer | string): string {
    return crypto
      .createHmac("sha256", this.webhookSecret)
      .update(rawBody)
      .digest("hex");
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (!signature || typeof signature !== "string") return false;
    const expected = this.signWebhookPayload(rawBody);
    const a = Buffer.from(signature.trim(), "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
}

export class DisabledPaymentGatewayAdapter implements PaymentGatewayAdapter {
  readonly providerName = "disabled";

  async createAttempt(): Promise<GatewayCreateAttemptResult> {
    throw new Error("Online payments are disabled because no payment gateway is active.");
  }

  async checkAttemptStatus(input: GatewayStatusCheckInput): Promise<GatewayStatusCheckResult> {
    return { status: "pending", amountPaise: input.amountPaise };
  }

  verifyWebhookSignature(): boolean {
    return false;
  }
}
