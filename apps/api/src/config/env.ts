import { type AppEnvironment, type PaymentMode, PROTOTYPE_MODES } from "@restaurant/shared";

export interface ApiConfig {
  port: number;
  environment: AppEnvironment;
  frontendOrigin: string;
  dataMode: typeof PROTOTYPE_MODES.DATA_MODE;
  paymentMode: PaymentMode;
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
  aiProvider: "dummy" | "sarvam";
  sarvamApiKey?: string;
  aiSessionRpm: number;
  aiSessionMaxMessages: number;
  aiRestaurantDailyCap: number;
  aiPriceInputPerMPaise: number;
  aiPriceCachedPerMPaise: number;
  aiPriceOutputPerMPaise: number;
  otpHmacSecret?: string;
  phoneHmacSecret?: string;
  logHashSecret?: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  razorpayWebhookSecret?: string;
  razorpayFlowMode: "checkout" | "dynamic_upi_qr";
  trustProxyHops: number;
  debugProxyHeaders: boolean;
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
  const rawPaymentMode = (env.PAYMENT_MODE ?? "").trim();
  if (rawEnv === "production" && rawPaymentMode === PROTOTYPE_MODES.PAYMENT_MODE) {
    throw new Error(
      `Refusing to start in production with PAYMENT_MODE="${PROTOTYPE_MODES.PAYMENT_MODE}".`
    );
  }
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

  // Fail closed: missing or unknown PAYMENT_MODE defaults to "disabled" (simulator OFF).
  const paymentMode: PaymentMode =
    rawPaymentMode === PROTOTYPE_MODES.PAYMENT_MODE
      ? "test_only"
      : rawPaymentMode === "gateway"
        ? "gateway"
        : "disabled";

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

  const rawAiProvider = (env.AI_PROVIDER ?? "dummy").trim().toLowerCase();
  if (rawAiProvider !== "dummy" && rawAiProvider !== "sarvam") {
    throw new Error(`Unsupported AI_PROVIDER "${rawAiProvider}". Expected "dummy" or "sarvam".`);
  }
  const aiProvider: "dummy" | "sarvam" = rawAiProvider;

  const aiSessionRpm = Math.max(1, Number.parseInt(env.AI_SESSION_RPM ?? "10", 10) || 10);
  const aiSessionMaxMessages = Math.max(
    1,
    Number.parseInt(env.AI_SESSION_MAX_MESSAGES ?? "60", 10) || 60
  );
  const aiRestaurantDailyCap = Math.max(
    1,
    Number.parseInt(env.AI_RESTAURANT_DAILY_CAP ?? "1200", 10) || 1200
  );
  const aiPriceInputPerMPaise = Math.max(
    0,
    Number.parseFloat(env.AI_PRICE_INPUT_PER_M_PAISE ?? "1000") || 1000
  );
  const aiPriceCachedPerMPaise = Math.max(
    0,
    Number.parseFloat(env.AI_PRICE_CACHED_PER_M_PAISE ?? "25") || 25
  );
  const aiPriceOutputPerMPaise = Math.max(
    0,
    Number.parseFloat(env.AI_PRICE_OUTPUT_PER_M_PAISE ?? "2500") || 2500
  );

  const logHashSecret = env.LOG_HASH_SECRET?.trim() || undefined;
  if (!logHashSecret && rawEnv !== "test") {
    throw new Error(`LOG_HASH_SECRET is required in "${rawEnv}" environment.`);
  }

  const rawTrustProxyHops = (env.TRUST_PROXY_HOPS ?? "1").trim();
  const trustProxyHops = Number.parseInt(rawTrustProxyHops, 10);
  if (!/^\d+$/.test(rawTrustProxyHops) || !Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 20) {
    throw new Error(`Invalid TRUST_PROXY_HOPS "${rawTrustProxyHops}". Expected an integer between 0 and 20.`);
  }

  const debugProxyHeadersRaw = (env.DEBUG_PROXY_HEADERS ?? "false").trim().toLowerCase();
  const debugProxyHeaders = debugProxyHeadersRaw === "true" || debugProxyHeadersRaw === "1";

  return {
    port,
    environment: rawEnv as AppEnvironment,
    frontendOrigin,
    dataMode: PROTOTYPE_MODES.DATA_MODE,
    paymentMode,
    supabaseDbUrl: env.SUPABASE_DB_URL?.trim() || undefined,
    supabaseDirectUrl: env.SUPABASE_DIRECT_URL?.trim() || undefined,
    supabaseSslRejectUnauthorized,
    resendApiKey: env.RESEND_API_KEY?.trim() || undefined,
    resendFromEmail:
      env.RESEND_FROM_EMAIL?.trim() || "Restaurant Prototype <onboarding@resend.dev>",
    aiProvider,
    sarvamApiKey: env.SARVAM_API_KEY?.trim() || undefined,
    aiSessionRpm,
    aiSessionMaxMessages,
    aiRestaurantDailyCap,
    aiPriceInputPerMPaise,
    aiPriceCachedPerMPaise,
    aiPriceOutputPerMPaise,
    otpHmacSecret: env.OTP_HMAC_SECRET?.trim() || undefined,
    phoneHmacSecret: env.PHONE_HMAC_SECRET?.trim() || undefined,
    logHashSecret,
    razorpayKeyId,
    razorpayKeySecret: env.RAZORPAY_KEY_SECRET?.trim() || undefined,
    razorpayWebhookSecret: env.RAZORPAY_WEBHOOK_SECRET?.trim() || undefined,
    razorpayFlowMode,
    trustProxyHops,
    debugProxyHeaders,
  };
}
