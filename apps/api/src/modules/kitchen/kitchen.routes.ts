import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS, type ApiErrorResponse } from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateParams } from "../../middleware/validate.js";
import { ticketIdParamsSchema } from "../../security/validation-schemas.js";
import { KitchenService, KitchenServiceError } from "./kitchen.service.js";

function handleKitchenError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof KitchenServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createKitchenRouter(
  pool: Pick<Pool, "connect" | "query">,
  kitchenService: KitchenService
): Router {
  const router = Router();
  const staffAuth = requireStaffAuth(pool);
  const kitchenOrAdmin = requireRole("kitchen", "admin");
  const kitchenOnly = requireRole("kitchen");

  router.get(
    API_PATHS.KITCHEN_TICKETS,
    staffAuth,
    kitchenOrAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const tickets = await kitchenService.listTickets(req.staffSession!.restaurantId);
        res.json({ tickets });
      } catch (err) {
        handleKitchenError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.KITCHEN_TICKETS}/:ticketId/start`,
    staffAuth,
    kitchenOnly,
    validateParams(ticketIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ticket = await kitchenService.startTicket(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.ticketId ?? "")
        );
        res.json({ ticket });
      } catch (err) {
        handleKitchenError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.KITCHEN_TICKETS}/:ticketId/ready`,
    staffAuth,
    kitchenOnly,
    validateParams(ticketIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ticket = await kitchenService.markTicketReady(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.ticketId ?? "")
        );
        res.json({ ticket });
      } catch (err) {
        handleKitchenError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.KITCHEN_TICKETS}/:ticketId/acknowledge-cancel`,
    staffAuth,
    kitchenOnly,
    validateParams(ticketIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ticket = await kitchenService.acknowledgeCancelledTicket(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.ticketId ?? "")
        );
        res.json({ ticket });
      } catch (err) {
        handleKitchenError(err, res, next);
      }
    }
  );

  return router;
}
