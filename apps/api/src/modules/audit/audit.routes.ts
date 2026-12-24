import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS, type ApiErrorResponse } from "@restaurant/shared";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateBody } from "../../middleware/validate.js";
import { privacyConsentWithdrawSchema } from "../../security/validation-schemas.js";
import { AuditService, AuditServiceError } from "./audit.service.js";

export function createAuditRouter(
  pool: Pick<Pool, "connect" | "query">,
  auditService: AuditService
): Router {
  const router = Router();
  const staffAuth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");
  const guestAuth = requireGuestAuth(pool);

  router.get(
    API_PATHS.ADMIN_AUDIT_EVENTS,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const limit = Number(req.query.limit ?? 100);
        const events = await auditService.listAuditEvents(req.staffSession!.restaurantId, limit);
        res.json({ events });
      } catch (err) {
        if (err instanceof AuditServiceError) {
          res.status(err.statusCode).json({
            error: { code: err.code, message: err.message },
          } satisfies ApiErrorResponse);
          return;
        }
        next(err);
      }
    }
  );

  router.get(API_PATHS.PRIVACY_NOTICE, (_req: Request, res: Response) => {
    res.json({ notice: auditService.getPrivacyNotice() });
  });

  router.post(
    API_PATHS.PRIVACY_CONSENT_WITHDRAW,
    guestAuth,
    validateBody(privacyConsentWithdrawSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.guestSession?.primaryDinerId) {
          res.status(400).json({
            error: { code: "PRIMARY_DINER_REQUIRED", message: "Primary diner required." },
          } satisfies ApiErrorResponse);
          return;
        }
        const body = (req.body ?? {}) as { source?: string };
        const result = await auditService.withdrawMarketingConsent({
          restaurantId: req.guestSession.restaurantId,
          primaryDinerId: req.guestSession.primaryDinerId,
          source: String(body.source ?? "guest_portal"),
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
