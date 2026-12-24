import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type CreateOnlinePaymentRequest,
  type PaymentMode,
  type VerifyCashPaymentRequest,
} from "@restaurant/shared";
import {
  GUEST_SESSION_COOKIE_NAME,
  requireGuestAuth,
} from "../../middleware/guest-auth.middleware.js";
import {
  parseCookies,
  requireRole,
  requireStaffAuth,
  STAFF_SESSION_COOKIE_NAME,
} from "../../middleware/staff-auth.middleware.js";
import { BillingServiceError } from "../billing/billing.service.js";
import { sendValidationError, validateBody, validateParams } from "../../middleware/validate.js";
import {
  attemptIdParamsSchema,
  billIdParamsSchema,
  paymentCashIntentSchema,
  paymentOnlineSchema,
  paymentReconcileSchema,
  paymentVerifyCashSchema,
} from "../../security/validation-schemas.js";
import { PaymentsService, PaymentsServiceError } from "./payments.service.js";

function handlePaymentsError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof PaymentsServiceError || err instanceof BillingServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

function runMiddleware(
  middleware: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
  req: Request,
  res: Response
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };
    res.once("finish", () => done(false));
    Promise.resolve(
      middleware(req, res, (err?: unknown) => {
        if (err) {
          if (!settled) {
            settled = true;
            reject(err);
          }
          return;
        }
        done(true);
      })
    ).catch((err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

export interface PaymentsRouterOptions {
  paymentMode?: PaymentMode;
  isSimulatorActive?: boolean;
}

export function createPaymentsRouter(
  pool: Pick<Pool, "connect" | "query">,
  paymentsService: PaymentsService,
  options: PaymentsRouterOptions = {}
): Router {
  const router = Router();
  const paymentMode = options.paymentMode ?? "disabled";
  const isSimulatorActive = options.isSimulatorActive === true && paymentMode === "test_only";
  const guestAuth = requireGuestAuth(pool);
  const staffAuth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");
  const waiterOrAdmin = requireRole("waiter", "admin");

  // Guest controller chooses Cash to pay the bill
  router.post(
    API_PATHS.PAYMENTS_CASH_INTENT,
    guestAuth,
    validateBody(paymentCashIntentSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as { idempotencyKey?: string };
        const result = await paymentsService.createCashIntent({
          restaurantId: req.guestSession!.restaurantId,
          tableSessionId: req.guestSession!.tableSessionId,
          idempotencyKey: String(body.idempotencyKey ?? ""),
        });
        res.status(201).json(result);
      } catch (err) {
        handlePaymentsError(err, res, next);
      }
    }
  );

  // Waiter or Admin marks cash collected
  router.post(
    `${API_PATHS.PAYMENTS_CASH_COLLECTED}/:billId/cash-collected`,
    staffAuth,
    waiterOrAdmin,
    validateParams(billIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await paymentsService.markCashCollected({
          restaurantId: req.staffSession!.restaurantId,
          staffId: req.staffSession!.staffId,
          billId: String(req.params.billId ?? ""),
        });
        res.json(result);
      } catch (err) {
        handlePaymentsError(err, res, next);
      }
    }
  );

  // Guest controller or Admin can initiate an online (UPI/Card) payment attempt
  router.post(
    API_PATHS.PAYMENTS_ONLINE,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (paymentMode === "disabled") {
          res.status(403).json({
            error: {
              code: "ONLINE_PAYMENT_DISABLED",
              message: "Online payments are disabled in this payment mode.",
            },
          } satisfies ApiErrorResponse);
          return;
        }
        const parsed = paymentOnlineSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          sendValidationError(res, "body", parsed.error.issues);
          return;
        }
        req.body = parsed.data;
        const cookies = parseCookies(req.headers.cookie);
        const body = parsed.data as Partial<CreateOnlinePaymentRequest>;

        if (cookies[STAFF_SESSION_COOKIE_NAME]) {
          const ok = await runMiddleware(staffAuth, req, res);
          if (!ok) return;
          const okRole = await runMiddleware(adminOnly, req, res);
          if (!okRole || !req.staffSession) return;

          const attempt = await paymentsService.createOnlineAttempt({
            restaurantId: req.staffSession.restaurantId,
            billId: body.billId,
            method: String(body.method ?? ""),
            amountPaise: Number(body.amountPaise ?? 0),
            idempotencyKey: String(body.idempotencyKey ?? ""),
          });
          res.status(201).json({ attempt });
          return;
        }

        if (cookies[GUEST_SESSION_COOKIE_NAME]) {
          const ok = await runMiddleware(guestAuth, req, res);
          if (!ok || !req.guestSession) return;

          const attempt = await paymentsService.createOnlineAttempt({
            restaurantId: req.guestSession.restaurantId,
            tableSessionId: req.guestSession.tableSessionId,
            method: String(body.method ?? ""),
            amountPaise: Number(body.amountPaise ?? 0),
            idempotencyKey: String(body.idempotencyKey ?? ""),
          });
          res.status(201).json({ attempt });
          return;
        }

        const errBody: ApiErrorResponse = {
          error: { code: "UNAUTHORIZED", message: "Authentication required." },
        };
        res.status(401).json(errBody);
      } catch (err) {
        handlePaymentsError(err, res, next);
      }
    }
  );

  // Admin-only cash payment verification
  router.post(
    `${API_PATHS.BILLING_ADMIN}/:billId/pay-cash`,
    staffAuth,
    adminOnly,
    validateParams(billIdParamsSchema),
    validateBody(paymentVerifyCashSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<VerifyCashPaymentRequest>;
        const result = await paymentsService.verifyCashPayment({
          restaurantId: req.staffSession!.restaurantId,
          adminStaffId: req.staffSession!.staffId,
          billId: String(req.params.billId ?? ""),
          idempotencyKey: String(body.idempotencyKey ?? ""),
        });
        res.json(result);
      } catch (err) {
        handlePaymentsError(err, res, next);
      }
    }
  );

  // Gateway status reconciliation (Admin or Guest controller)
  router.post(
    `${API_PATHS.PAYMENTS_RECONCILE}/:attemptId/reconcile`,
    validateParams(attemptIdParamsSchema),
    validateBody(paymentReconcileSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = parseCookies(req.headers.cookie);
        let restaurantId: string | undefined;
        let guestTableSessionId: string | undefined;
        let isAdminCaller = false;

        if (cookies[STAFF_SESSION_COOKIE_NAME]) {
          const ok = await runMiddleware(staffAuth, req, res);
          if (!ok) return;
          const okRole = await runMiddleware(adminOnly, req, res);
          if (!okRole || !req.staffSession) return;
          restaurantId = req.staffSession.restaurantId;
          isAdminCaller = true;
        } else if (cookies[GUEST_SESSION_COOKIE_NAME]) {
          const ok = await runMiddleware(guestAuth, req, res);
          if (!ok || !req.guestSession) return;
          restaurantId = req.guestSession.restaurantId;
          guestTableSessionId = req.guestSession.tableSessionId;
        } else {
          res.status(401).json({
            error: { code: "UNAUTHORIZED", message: "Authentication required." },
          } satisfies ApiErrorResponse);
          return;
        }

        const body = (req.body ?? {}) as { simulatedOutcome?: "succeeded" | "failed" | "expired" };
        if (body.simulatedOutcome !== undefined) {
          if (!isAdminCaller) {
            res.status(403).json({
              error: {
                code: "SIMULATED_OUTCOME_FORBIDDEN",
                message: "Guests cannot supply simulatedOutcome.",
              },
            } satisfies ApiErrorResponse);
            return;
          }
          if (!isSimulatorActive) {
            res.status(403).json({
              error: {
                code: "SIMULATOR_DISABLED",
                message: "Payment simulator is disabled in this mode.",
              },
            } satisfies ApiErrorResponse);
            return;
          }
        }

        const attempt = await paymentsService.reconcileAttempt({
          restaurantId,
          attemptId: String(req.params.attemptId ?? ""),
          ...(guestTableSessionId ? { tableSessionId: guestTableSessionId } : {}),
          simulatedOutcome: body.simulatedOutcome,
          allowSimulation: isSimulatorActive && isAdminCaller,
        });
        res.json({ attempt });
      } catch (err) {
        handlePaymentsError(err, res, next);
      }
    }
  );

  // Verified payment webhook inbox
  router.post(
    API_PATHS.PAYMENTS_WEBHOOK,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
        if (!rawBody || rawBody.length === 0) {
          res.status(400).json({
            error: {
              code: "MISSING_RAW_BODY",
              message: "Raw webhook payload is required for signature verification.",
            },
          } satisfies ApiErrorResponse);
          return;
        }
        const signature =
          req.header("x-razorpay-signature") ?? req.header("x-payment-signature");
        const result = await paymentsService.handleWebhook({
          rawBody,
          signature,
          payload: (req.body ?? {}) as Record<string, unknown>,
        });
        res.json(result);
      } catch (err) {
        handlePaymentsError(err, res, next);
      }
    }
  );

  return router;
}
