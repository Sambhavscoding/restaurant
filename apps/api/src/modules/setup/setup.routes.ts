import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type CreateTableRequest,
  type UpdateOutletRequest,
  type UpdateTableRequest,
} from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  setupCreateTableSchema,
  setupUpdateOutletSchema,
  setupUpdateTableSchema,
  tableIdParamsSchema,
} from "../../security/validation-schemas.js";
import { SetupService, SetupServiceError } from "./setup.service.js";

function handleSetupError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof SetupServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createSetupRouter(
  pool: Pick<Pool, "connect" | "query">,
  setupService: SetupService
): Router {
  const router = Router();
  const auth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");

  router.get(
    API_PATHS.ADMIN_OUTLET,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await setupService.getOutletAndTables(req.staffSession!.restaurantId);
        res.json(result);
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.patch(
    API_PATHS.ADMIN_OUTLET,
    auth,
    adminOnly,
    validateBody(setupUpdateOutletSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<UpdateOutletRequest>;
        const outlet = await setupService.updateOutlet(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          {
            name: String(body.name ?? ""),
            gstRateBps: body.gstRateBps,
            aiChatEnabled: body.aiChatEnabled,
            timezone: body.timezone,
          }
        );
        res.json({ outlet });
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.ADMIN_TABLES,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await setupService.getOutletAndTables(req.staffSession!.restaurantId);
        res.json(result);
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.ADMIN_TABLES,
    auth,
    adminOnly,
    validateBody(setupCreateTableSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CreateTableRequest>;
        const table = await setupService.createTable(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          {
            tableNumber: String(body.tableNumber ?? ""),
            assignedWaiterId: body.assignedWaiterId ?? null,
          }
        );
        res.status(201).json({ table });
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.ADMIN_TABLES}/:tableId`,
    auth,
    adminOnly,
    validateParams(tableIdParamsSchema),
    validateBody(setupUpdateTableSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<UpdateTableRequest>;
        const table = await setupService.updateTable(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? ""),
          {
            tableNumber: body.tableNumber,
            assignedWaiterId: body.assignedWaiterId,
          }
        );
        res.json({ table });
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_TABLES}/:tableId/regenerate-qr`,
    auth,
    adminOnly,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const table = await setupService.regenerateQrToken(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.json({ table });
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_TABLES}/:tableId/deactivate`,
    auth,
    adminOnly,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const table = await setupService.deactivateTable(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.json({ table });
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_TABLES}/:tableId/reactivate`,
    auth,
    adminOnly,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const table = await setupService.reactivateTable(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.json({ table });
      } catch (err) {
        handleSetupError(err, res, next);
      }
    }
  );

  return router;
}
