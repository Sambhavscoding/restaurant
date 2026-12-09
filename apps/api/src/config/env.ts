import { type AppEnvironment, PROTOTYPE_MODES } from "@restaurant/shared";

export interface ApiConfig {
  port: number;
  environment: AppEnvironment;
  frontendOrigin: string;
  dataMode: typeof PROTOTYPE_MODES.DATA_MODE;
  paymentMode: typeof PROTOTYPE_MODES.PAYMENT_MODE;
  /**
   * Optional in RO-01/RO-02; never queried by /health or /api/health.
   * SUPABASE_DB_URL uses the transaction pooler with a restricted NOBYPASSRLS role.
   * SUPABASE_DIRECT_URL is used only for schema migrations.
   */
  supabaseDbUrl?: string;
  supabaseDirectUrl?: string;
  supabaseSslRejectUnauthorized: boolean;
  resendApiKey?: string;
  resendFromEmail: string;
  otpHmacSecret?: string;
  phoneHmacSecret?: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  razorpayWebhookSecret?: string;
  razorpayFlowMode: "checkout" | "dynamic_upi_qr";
}

const ALLOWED_ENVIRONMENTS: ReadonlySet<string> = new Set([
  "development",
  "prototype",
  "test",
]);

/**
 * Loads and validates API environment configuration.
 * Explicitly blocks silent selection of production hosts, live data, or live payments.
 */
export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const rawEnv = (env.APP_ENV ?? env.NODE_ENV ?? "development").trim();
  if (!ALLOWED_ENVIRONMENTS.has(rawEnv)) {
    throw new Error(
      `Unsupported APP_ENV/NODE_ENV "${rawEnv}". Pitch prototype allows only: development, prototype, test.`
    );
  }

  const dataMode = (env.PROTOTYPE_DATA_MODE ?? PROTOTYPE_MODES.DATA_MODE).trim();
  if (dataMode !== PROTOTYPE_MODES.DATA_MODE) {
    throw new Error(
      `Unsupported PROTOTYPE_DATA_MODE "${dataMode}". Pitch prototype must use "${PROTOTYPE_MODES.DATA_MODE}".`
    );
  }

  const paymentMode = (env.PAYMENT_MODE ?? PROTOTYPE_MODES.PAYMENT_MODE).trim();
  if (paymentMode !== PROTOTYPE_MODES.PAYMENT_MODE) {
    throw new Error(
      `Unsupported PAYMENT_MODE "${paymentMode}". Pitch prototype must use "${PROTOTYPE_MODES.PAYMENT_MODE}".`
    );
  }

  const rawPort = env.PORT ?? "4000";
  const port = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT "${rawPort}".`);
  }

  const frontendOrigin = (env.FRONTEND_ORIGIN ?? "http://localhost:3000").trim();

  const sslRejectRaw = (env.SUPABASE_SSL_REJECT_UNAUTHORIZED ?? "true").trim().toLowerCase();
  const supabaseSslRejectUnauthorized = sslRejectRaw !== "false";

  const razorpayKeyId = env.RAZORPAY_KEY_ID?.trim() || undefined;
  if (razorpayKeyId && razorpayKeyId.startsWith("rzp_live_")) {
    throw new Error(
      "Live Razorpay credentials (rzp_live_*) are blocked in prototype test_only mode."
    );
  }
  const rawFlowMode = (env.RAZORPAY_FLOW_MODE ?? "checkout").trim();
  const razorpayFlowMode =
    rawFlowMode === "dynamic_upi_qr" ? "dynamic_upi_qr" : "checkout";

  return {
    port,
    environment: rawEnv as AppEnvironment,
    frontendOrigin,
    dataMode: PROTOTYPE_MODES.DATA_MODE,
    paymentMode: PROTOTYPE_MODES.PAYMENT_MODE,
    supabaseDbUrl: env.SUPABASE_DB_URL?.trim() || undefined,
    supabaseDirectUrl: env.SUPABASE_DIRECT_URL?.trim() || undefined,
    supabaseSslRejectUnauthorized,
    resendApiKey: env.RESEND_API_KEY?.trim() || undefined,
    resendFromEmail:
      env.RESEND_FROM_EMAIL?.trim() || "Restaurant Prototype <onboarding@resend.dev>",
    otpHmacSecret: env.OTP_HMAC_SECRET?.trim() || undefined,
    phoneHmacSecret: env.PHONE_HMAC_SECRET?.trim() || undefined,
    razorpayKeyId,
    razorpayKeySecret: env.RAZORPAY_KEY_SECRET?.trim() || undefined,
    razorpayWebhookSecret: env.RAZORPAY_WEBHOOK_SECRET?.trim() || undefined,
    razorpayFlowMode,
  };
}
