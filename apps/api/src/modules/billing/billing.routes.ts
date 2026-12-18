import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS, type ApiErrorResponse } from "@restaurant/shared";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { BillingService, BillingServiceError } from "./billing.service.js";

function handleBillingError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof BillingServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createBillingRouter(
  pool: Pick<Pool, "connect" | "query">,
  billingService: BillingService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);
  const staffAuth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");
  const waiterOrAdmin = requireRole("waiter", "admin");

  router.get(
    API_PATHS.BILLING_GUEST,
    guestAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const bill = await billingService.recalculateAndGetBill(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId
        );
        res.json({ bill });
      } catch (err) {
        handleBillingError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.BILLING_REQUEST,
    guestAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const bill = await billingService.requestBill(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId
        );
        res.json({ bill });
      } catch (err) {
        handleBillingError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.BILLING_WAITER,
    staffAuth,
    waiterOrAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const bills = await billingService.listAdminBills(req.staffSession!.restaurantId);
        res.json({ bills });
      } catch (err) {
        handleBillingError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.BILLING_ADMIN,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const bills = await billingService.listAdminBills(req.staffSession!.restaurantId);
        res.json({ bills });
      } catch (err) {
        handleBillingError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.ADMIN_REPORTS_DAILY,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const dateParam = typeof req.query.date === "string" ? req.query.date : undefined;
        const report = await billingService.getDailySalesReport(
          req.staffSession!.restaurantId,
          dateParam
        );
        res.json({ report });
      } catch (err) {
        handleBillingError(err, res, next);
      }
    }
  );

  return router;
}
