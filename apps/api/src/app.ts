import crypto from "node:crypto";
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import type { Pool } from "pg";
import { API_PATHS, type ApiErrorResponse } from "@restaurant/shared";
import type { ApiConfig } from "./config/env.js";
import { createHealthRouter } from "./modules/health/health.routes.js";
import { createPrototypeRouter } from "./modules/prototype/prototype.routes.js";
import { createCsrfMiddleware } from "./middleware/csrf.js";
import { createApiRateLimiters } from "./middleware/rate-limit.js";
import { configureSecurityLogSecret, logSecurityEvent } from "./security/security-log.js";
import { createEmailSender, E2eMemoryEmailSender, type EmailSender } from "./auth/email-sender.js";
import {
  StaffAuthService,
  type SessionRevocationHook,
} from "./auth/staff-auth.service.js";
import { createStaffAuthRouter } from "./auth/staff-auth.routes.js";
import { createStaffManagementRouter } from "./auth/staff.routes.js";
import { SetupService } from "./modules/setup/setup.service.js";
import { createSetupRouter } from "./modules/setup/setup.routes.js";
import { MenuService, type MenuEventListener } from "./modules/menu/menu.service.js";
import { createMenuRouter } from "./modules/menu/menu.routes.js";
import { createSarvamChatClient } from "./modules/ai-ordering/sarvam-client.js";
import { createSarvamDocAiClient } from "./modules/menu-import/sarvam-doc-ai.client.js";
import { MenuImportService } from "./modules/menu-import/menu-import.service.js";
import { createMenuImportRouter } from "./modules/menu-import/menu-import.routes.js";
import { KitchenService, type KitchenEventListener } from "./modules/kitchen/kitchen.service.js";
import { createKitchenRouter } from "./modules/kitchen/kitchen.routes.js";
import { BillingService } from "./modules/billing/billing.service.js";
import { createBillingRouter } from "./modules/billing/billing.routes.js";
import {
  DisabledPaymentGatewayAdapter,
  TestPaymentSimulatorAdapter,
  type PaymentGatewayAdapter,
} from "./modules/payments/payment-gateway.adapter.js";
import { RazorpaySandboxAdapter } from "./modules/payments/providers/razorpay/razorpay.adapter.js";
import {
  PaymentsService,
  type PaymentEventListener,
} from "./modules/payments/payments.service.js";
import { createPaymentsRouter } from "./modules/payments/payments.routes.js";
import { LoyaltyService } from "./modules/loyalty/loyalty.service.js";
import { createLoyaltyRouter } from "./modules/loyalty/loyalty.routes.js";
import { DummyBenchmarkAiAdapter, type AiOrderingModelAdapter } from "./modules/ai-ordering/ai-adapter.js";
import { createAiMetricsRouter } from "./modules/ai-ordering/ai-metrics.routes.js";
import { AiMetricsService } from "./modules/ai-ordering/ai-metrics.service.js";
import { AiOrderingService } from "./modules/ai-ordering/ai-ordering.service.js";
import { createAiOrderingRouter } from "./modules/ai-ordering/ai-ordering.routes.js";
import {
  SARVAM_WAITER_TOTAL_TIMEOUT_MS,
  SarvamAiAdapter,
} from "./modules/ai-ordering/sarvam-adapter.js";
import { AuditService } from "./modules/audit/audit.service.js";
import { createAuditRouter } from "./modules/audit/audit.routes.js";
import { RecoveryService, type RecoveryEventListener } from "./modules/recovery/recovery.service.js";
import { createRecoveryRouter } from "./modules/recovery/recovery.routes.js";
import {
  TableSessionsService,
  type TableSessionEventListener,
} from "./modules/tables/table-sessions.service.js";
import { createTablesRouter } from "./modules/tables/tables.routes.js";
import { GuestJoinService } from "./modules/guest-sessions/guest-join.service.js";
import { createGuestJoinRouter } from "./modules/guest-sessions/guest-join.routes.js";
import {
  CartsService,
  type CartEventListener,
} from "./modules/carts/carts.service.js";
import { createCartsRouter } from "./modules/carts/carts.routes.js";
import {
  OrdersService,
  type OrderEventListener,
} from "./modules/orders/orders.service.js";
import { createOrdersRouter } from "./modules/orders/orders.routes.js";
import {
  ServiceRequestsService,
  type ServiceRequestEventListener,
} from "./modules/service-requests/service-requests.service.js";
import { createServiceRequestsRouter } from "./modules/service-requests/service-requests.routes.js";
import { WsTicketsService } from "./modules/ws-tickets/ws-tickets.service.js";
import { createWsTicketsRouter } from "./modules/ws-tickets/ws-tickets.routes.js";

export interface AppDependencies {
  pool?: Pick<Pool, "connect" | "query">;
  emailSender?: EmailSender;
  onSessionsRevoked?: SessionRevocationHook;
  tableSessionEvents?: TableSessionEventListener;
  cartEvents?: CartEventListener;
  orderEvents?: OrderEventListener;
  serviceRequestEvents?: ServiceRequestEventListener;
  kitchenEvents?: KitchenEventListener;
  menuEvents?: MenuEventListener;
  paymentEvents?: PaymentEventListener;
  paymentGateway?: PaymentGatewayAdapter;
  aiAdapter?: AiOrderingModelAdapter;
  recoveryEvents?: RecoveryEventListener;
}

/**
 * Creates the single modular TypeScript API application.
 * All domain modules live in this single deployment (no microservices).
 */
export function createApp(config: ApiConfig, deps: AppDependencies = {}): Express {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxyHops);

  if (config.debugProxyHeaders) {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      console.info(
        JSON.stringify({
          event: "debug_proxy_headers",
          method: req.method,
          path: req.path,
          ip: req.ip,
          xForwardedFor: req.get("x-forwarded-for") ?? null,
          trustProxyHops: config.trustProxyHops,
        })
      );
      next();
    });
  }

  if (config.logHashSecret) {
    configureSecurityLogSecret(config.logHashSecret);
  }

  app.use((req: Request, res: Response, next: NextFunction) => {
    const reqWithId = req as Request & { requestId?: string };
    reqWithId.requestId = crypto.randomUUID();
    res.setHeader("X-Request-Id", reqWithId.requestId);
    res.on("finish", () => {
      if (res.statusCode === 401 || res.statusCode === 403) {
        logSecurityEvent({
          event: res.statusCode === 401 ? "access_denied_401" : "access_denied_403",
          requestId: reqWithId.requestId,
          ip: req.ip || "unknown",
          actorType: req.staffSession
            ? "staff"
            : req.guestSession
              ? "guest"
              : "anonymous",
          actorId: req.staffSession?.staffId ?? req.guestSession?.tableSessionId,
          restaurantId: req.staffSession?.restaurantId ?? req.guestSession?.restaurantId,
          route: `${req.method} ${req.path}`,
          outcome: `http_${res.statusCode}`,
        });
      }
    });
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
        },
      },
      hsts: {
        maxAge: 15_552_000,
        includeSubDomains: true,
      },
    })
  );

  app.use(
    cors({
      origin: config.frontendOrigin,
      credentials: true,
    })
  );

  app.use(
    express.json({
      limit: "256kb",
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  app.use(createCsrfMiddleware(config.frontendOrigin));

  const rateLimitHashSecret =
    config.otpHmacSecret ?? "rate-limit-fallback-secret-test-only";
  const rateLimiters = createApiRateLimiters({
    hashSecret: rateLimitHashSecret,
    pool: deps.pool,
    onRateLimited: (req, routeLabel) => {
      logSecurityEvent({
        event: "rate_limited",
        requestId: (req as Request & { requestId?: string }).requestId,
        ip: req.ip || "unknown",
        actorType: req.staffSession ? "staff" : req.guestSession ? "guest" : "anonymous",
        actorId: req.staffSession?.staffId ?? req.guestSession?.tableSessionId,
        restaurantId: req.staffSession?.restaurantId ?? req.guestSession?.restaurantId,
        route: `${req.method} ${req.path} (${routeLabel})`,
        outcome: "http_429",
      });
    },
  });
  app.use(rateLimiters.resolveSessionBucket);
  app.use(rateLimiters.global);
  app.use(rateLimiters.globalSession);
  app.post(
    API_PATHS.STAFF_AUTH_REQUEST_OTP,
    rateLimiters.staffRequestOtpIp,
    rateLimiters.staffRequestOtpEmail
  );
  app.post(API_PATHS.STAFF_AUTH_VERIFY_OTP, rateLimiters.staffVerifyOtpIp);
  app.post(
    API_PATHS.LOYALTY_OTP_REQUEST,
    rateLimiters.loyaltyOtpIp,
    rateLimiters.loyaltyOtpRequestPhone
  );
  app.post(
    API_PATHS.LOYALTY_OTP_VERIFY,
    rateLimiters.loyaltyOtpIp,
    rateLimiters.loyaltyOtpVerifyPhone
  );
  app.get(API_PATHS.GUEST_JOIN_INFO, rateLimiters.guestJoinIp);
  app.post(API_PATHS.GUEST_JOIN, rateLimiters.guestJoinIp);
  app.post(API_PATHS.PAYMENTS_WEBHOOK, rateLimiters.paymentsWebhookIp);

  // Health check (queries database when pool is configured) & prototype status
  app.use(createHealthRouter(config, deps.pool));
  app.use(createPrototypeRouter(config));

  // Staff authentication & provisioning (RO-03)
  if (deps.pool) {
    const otpSecret =
      config.otpHmacSecret ??
      (config.environment === "test" ? "test-only-hmac-secret-do-not-use-in-prod" : undefined);
    if (!otpSecret) {
      throw new Error("OTP_HMAC_SECRET is required when database pool is enabled.");
    }
    const emailSender = deps.emailSender ?? createEmailSender(config);
    if (emailSender instanceof E2eMemoryEmailSender) {
      app.get("/api/test/captured-otp", (req: Request, res: Response) => {
        const email = typeof req.query.email === "string" ? req.query.email : "";
        const code = email ? emailSender.getLatestCode(email) : null;
        if (!code) {
          res.status(404).json({ error: { code: "NOT_FOUND", message: "No captured OTP." } });
          return;
        }
        res.json({ code });
      });
    }
    const authService = new StaffAuthService(
      deps.pool,
      emailSender,
      otpSecret,
      deps.onSessionsRevoked
    );
    app.use(createStaffAuthRouter(config, deps.pool, authService));
    app.use(createStaffManagementRouter(deps.pool, authService));

    const setupService = new SetupService(deps.pool);
    app.use(createSetupRouter(deps.pool, setupService));

    const menuService = new MenuService(deps.pool, deps.menuEvents);
    app.use(createMenuRouter(deps.pool, menuService));

    const sarvamImportDocAi = createSarvamDocAiClient({ apiKey: config.sarvamApiKey });
    const sarvamImportChat = createSarvamChatClient({
      apiKey: config.sarvamApiKey,
      timeoutMs: 60_000,
    });
    const menuImportService = new MenuImportService(
      deps.pool,
      menuService,
      sarvamImportDocAi,
      sarvamImportChat.sendChatCompletion
    );
    app.use(
      createMenuImportRouter(deps.pool, menuImportService, {
        uploadLimiters: [
          rateLimiters.menuImportUploadConcurrency,
          rateLimiters.menuImportUploadIp,
          rateLimiters.menuImportUploadRestaurant,
        ],
      })
    );

    const kitchenService = new KitchenService(deps.pool, deps.kitchenEvents);
    app.use(createKitchenRouter(deps.pool, kitchenService));

    const phoneSecret =
      config.phoneHmacSecret ??
      (config.environment === "test" || config.environment === "development"
        ? "dev-only-phone-hmac-secret-do-not-use-in-prod"
        : undefined);
    if (!phoneSecret) {
      throw new Error("PHONE_HMAC_SECRET is required when database pool is enabled.");
    }

    const tableSessionsService = new TableSessionsService(
      deps.pool,
      phoneSecret,
      deps.tableSessionEvents
    );
    app.use(createTablesRouter(deps.pool, tableSessionsService));

    const guestJoinService = new GuestJoinService(
      deps.pool,
      phoneSecret,
      deps.tableSessionEvents
    );
    app.use(createGuestJoinRouter(config, deps.pool, guestJoinService));

    const recoveryService = new RecoveryService(deps.pool, deps.recoveryEvents);
    app.use(createRecoveryRouter(deps.pool, recoveryService));
    const isRecoveryActive = (restaurantId: string) =>
      recoveryService.isRecoveryActive(restaurantId);

    const auditService = new AuditService(deps.pool);
    app.use(createAuditRouter(deps.pool, auditService));

    const cartsService = new CartsService(
      deps.pool,
      menuService,
      deps.cartEvents,
      isRecoveryActive
    );
    app.use(createCartsRouter(deps.pool, cartsService));

    const serviceRequestsService = new ServiceRequestsService(
      deps.pool,
      deps.serviceRequestEvents
    );
    app.use(createServiceRequestsRouter(deps.pool, serviceRequestsService));

    const aiMetricsService = new AiMetricsService(deps.pool, config.aiRestaurantDailyCap, {
      inputPerMPaise: config.aiPriceInputPerMPaise,
      cachedPerMPaise: config.aiPriceCachedPerMPaise,
      outputPerMPaise: config.aiPriceOutputPerMPaise,
    });
    app.use(createAiMetricsRouter(deps.pool, aiMetricsService));

    const aiAdapter =
      deps.aiAdapter ??
      (config.aiProvider === "sarvam"
        ? new SarvamAiAdapter({ apiKey: config.sarvamApiKey })
        : new DummyBenchmarkAiAdapter());
    const aiOrderingService = new AiOrderingService(
      menuService,
      cartsService,
      aiAdapter,
      undefined,
      {
        pool: deps.pool,
        serviceRequests: serviceRequestsService,
        metricsService: aiMetricsService,
        modelTimeoutMs:
          config.aiProvider === "sarvam" ? SARVAM_WAITER_TOTAL_TIMEOUT_MS : 2500,
        sessionRpm: config.aiSessionRpm,
        sessionMaxMessages: config.aiSessionMaxMessages,
        restaurantDailyCap: config.aiRestaurantDailyCap,
        onTableAllergyHoldChanged: deps.tableSessionEvents?.onTableAllergyHoldChanged,
      }
    );
    app.use(createAiOrderingRouter(deps.pool, aiOrderingService));

    const ordersService = new OrdersService(
      deps.pool,
      menuService,
      deps.orderEvents,
      isRecoveryActive
    );
    app.use(createOrdersRouter(deps.pool, ordersService));

    const wsTicketsService = new WsTicketsService(deps.pool);
    app.use(createWsTicketsRouter(deps.pool, wsTicketsService));

    const billingService = new BillingService(deps.pool, {
      onBillUpdated: async (event) => {
        if (deps.paymentEvents?.onBillUpdated) {
          await deps.paymentEvents.onBillUpdated(event);
        }
      },
    });
    app.use(createBillingRouter(deps.pool, billingService));

    const loyaltyService = new LoyaltyService(
      deps.pool,
      emailSender,
      otpSecret,
      phoneSecret
    );
    app.use(createLoyaltyRouter(config, deps.pool, loyaltyService));

    const isSimulatorActive =
      config.paymentMode === "test_only" && (config.environment as string) !== "production";
    const paymentGateway =
      deps.paymentGateway ??
      (config.razorpayKeyId && config.razorpayKeySecret && config.razorpayWebhookSecret
        ? new RazorpaySandboxAdapter({
            keyId: config.razorpayKeyId,
            keySecret: config.razorpayKeySecret,
            webhookSecret: config.razorpayWebhookSecret,
            flowMode: config.razorpayFlowMode,
            paymentMode: config.paymentMode,
          })
        : isSimulatorActive
          ? new TestPaymentSimulatorAdapter(config.paymentMode, undefined, config.environment)
          : new DisabledPaymentGatewayAdapter());
    const paymentsService = new PaymentsService(
      deps.pool,
      paymentGateway,
      billingService,
      {
        onBillPaid: async (event) => {
          await loyaltyService.issueStampForPaidBill(event.restaurantId, event.billId).catch((err) => {
            console.error("[loyalty] stamp issuance failed:", err instanceof Error ? err.message : err);
          });
          if (deps.paymentEvents?.onBillPaid) {
            await deps.paymentEvents.onBillPaid(event);
          }
        },
        onBillUpdated: async (event) => {
          if (deps.paymentEvents?.onBillUpdated) {
            await deps.paymentEvents.onBillUpdated(event);
          }
        },
      }
    );
    app.use(
      createPaymentsRouter(deps.pool, paymentsService, {
        paymentMode: config.paymentMode,
        isSimulatorActive,
      })
    );
  }

  // 404 handler
  app.use((_req: Request, res: Response) => {
    const body: ApiErrorResponse = {
      error: {
        code: "NOT_FOUND",
        message: "Route not found",
      },
    };
    res.status(404).json(body);
  });

  // Error handler (never leaks secrets or stack traces)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error("Unhandled API error:", err.message);
    const body: ApiErrorResponse = {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred",
      },
    };
    res.status(500).json(body);
  });

  return app;
}
