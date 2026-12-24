import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS, type ApiErrorResponse, type RewardTier } from "@restaurant/shared";
import type { ApiConfig } from "../../config/env.js";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { validateBody } from "../../middleware/validate.js";
import {
  loyaltyMarketingConsentSchema,
  loyaltyOfferResponseSchema,
  loyaltyOtpRequestSchema,
  loyaltyOtpVerifySchema,
  loyaltyRatingsSchema,
  loyaltyRedeemSchema,
} from "../../security/validation-schemas.js";
import {
  parseCookies,
  requireRole,
  requireStaffAuth,
} from "../../middleware/staff-auth.middleware.js";
import { LoyaltyService, LoyaltyServiceError } from "./loyalty.service.js";

export const LOYALTY_SESSION_COOKIE_NAME = "ro_loyalty_session";

function handleLoyaltyError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof LoyaltyServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createLoyaltyRouter(
  config: ApiConfig,
  pool: Pick<Pool, "connect" | "query">,
  loyaltyService: LoyaltyService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);
  const staffAuth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");

  router.post(
    API_PATHS.LOYALTY_OFFER_RESPONSE,
    guestAuth,
    validateBody(loyaltyOfferResponseSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.guestSession?.primaryDinerId) {
          throw new LoyaltyServiceError("PRIMARY_DINER_REQUIRED", "Primary diner required.", 400);
        }
        const body = (req.body ?? {}) as { billId?: string; outcome?: "accepted" | "declined" };
        const result = await loyaltyService.recordOfferOutcome({
          restaurantId: req.guestSession.restaurantId,
          primaryDinerId: req.guestSession.primaryDinerId,
          billId: String(body.billId ?? ""),
          outcome: body.outcome as "accepted" | "declined",
        });
        res.json(result);
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.LOYALTY_OTP_REQUEST,
    validateBody(loyaltyOtpRequestSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          restaurantSlug?: string;
          phone?: string;
          email?: string;
          purpose?: "enroll" | "access";
          billId?: string;
        };
        const result = await loyaltyService.requestOtp({
          restaurantSlug: String(body.restaurantSlug ?? ""),
          phone: String(body.phone ?? ""),
          email: String(body.email ?? ""),
          purpose: (body.purpose ?? "access") as "enroll" | "access",
          billId: body.billId,
          ip: req.ip ?? "unknown",
          userAgent: req.get("user-agent") ?? "unknown",
        });
        res.json(result);
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.LOYALTY_OTP_VERIFY,
    validateBody(loyaltyOtpVerifySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          restaurantSlug?: string;
          phone?: string;
          code?: string;
          purpose?: "enroll" | "access";
          marketingConsent?: boolean;
        };
        const { sessionToken, card } = await loyaltyService.verifyOtp({
          restaurantSlug: String(body.restaurantSlug ?? ""),
          phone: String(body.phone ?? ""),
          code: String(body.code ?? ""),
          purpose: (body.purpose ?? "access") as "enroll" | "access",
          marketingConsent: body.marketingConsent === true,
        });

        res.cookie(LOYALTY_SESSION_COOKIE_NAME, sessionToken, {
          httpOnly: true,
          sameSite: "lax",
          secure:
            config.environment === "prototype" ||
            config.frontendOrigin.startsWith("https://"),
          path: "/",
          maxAge: 2 * 3600 * 1000,
        });
        res.json({ card });
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.LOYALTY_CARD,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies[LOYALTY_SESSION_COOKIE_NAME];
        const session = await loyaltyService.lookupSession(token ?? "");
        if (!session) {
          res.status(401).json({
            error: { code: "LOYALTY_UNAUTHORIZED", message: "Verify phone and email OTP first." },
          } satisfies ApiErrorResponse);
          return;
        }
        const card = await loyaltyService.getCard(session.restaurantId, session.loyaltyCardId);
        res.json({ card });
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.LOYALTY_MARKETING_CONSENT,
    validateBody(loyaltyMarketingConsentSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies[LOYALTY_SESSION_COOKIE_NAME];
        const session = await loyaltyService.lookupSession(token ?? "");
        if (!session) {
          res.status(401).json({
            error: { code: "LOYALTY_UNAUTHORIZED", message: "Verify phone and email OTP first." },
          } satisfies ApiErrorResponse);
          return;
        }
        const body = (req.body ?? {}) as { optedIn?: boolean };
        const card = await loyaltyService.updateMarketingConsent({
          restaurantId: session.restaurantId,
          loyaltyCardId: session.loyaltyCardId,
          optedIn: Boolean(body.optedIn),
          source: "loyalty_card",
        });
        res.json({ card });
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.LOYALTY_REDEEM,
    validateBody(loyaltyRedeemSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies[LOYALTY_SESSION_COOKIE_NAME];
        const session = await loyaltyService.lookupSession(token ?? "");
        if (!session) {
          res.status(401).json({
            error: { code: "LOYALTY_UNAUTHORIZED", message: "Verify phone and email OTP first." },
          } satisfies ApiErrorResponse);
          return;
        }
        const body = (req.body ?? {}) as {
          billId?: string;
          rewardTier?: RewardTier;
          idempotencyKey?: string;
        };
        const card = await loyaltyService.redeemReward({
          restaurantId: session.restaurantId,
          loyaltyCardId: session.loyaltyCardId,
          billId: String(body.billId ?? ""),
          rewardTier: body.rewardTier as RewardTier,
          idempotencyKey: String(body.idempotencyKey ?? ""),
        });
        res.json({ card });
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.LOYALTY_RATINGS,
    guestAuth,
    validateBody(loyaltyRatingsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          billId?: string;
          score?: number;
          privateFeedback?: string;
        };
        const result = await loyaltyService.submitRating({
          restaurantId: req.guestSession!.restaurantId,
          tableSessionId: req.guestSession!.tableSessionId,
          billId: String(body.billId ?? ""),
          score: Number(body.score ?? 0),
          privateFeedback: body.privateFeedback,
        });
        res.json(result);
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.ADMIN_REPORTS_PILOT,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const report = await loyaltyService.getPilotReport(req.staffSession!.restaurantId);
        res.json({ report });
      } catch (err) {
        handleLoyaltyError(err, res, next);
      }
    }
  );

  return router;
}
