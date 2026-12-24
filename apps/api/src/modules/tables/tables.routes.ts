import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type ChangePrimaryDinerRequest,
  type MoveTableRequest,
  type ReplaceJoinCodeRequest,
} from "@restaurant/shared";
import {
  requireRole,
  requireStaffAuth,
  requireTableAssignment,
} from "../../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  tableChangePrimaryDinerSchema,
  tableIdParamsSchema,
  tableMoveSchema,
  tableOptionalReasonSchema,
  tableReplaceCodeSchema,
} from "../../security/validation-schemas.js";
import { TableSessionError, TableSessionsService } from "./table-sessions.service.js";

function handleTableError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof TableSessionError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createTablesRouter(
  pool: Pick<Pool, "connect" | "query">,
  tableSessionsService: TableSessionsService
): Router {
  const router = Router();
  const auth = requireStaffAuth(pool);
  const waiterOrAdmin = requireRole("waiter", "admin");
  const assignedOrAdmin = requireTableAssignment(pool, { allowAdminOverride: true });

  router.get(
    API_PATHS.WAITER_TABLES,
    auth,
    waiterOrAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const tables = await tableSessionsService.listTablesWithSessions(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role
        );
        res.json({ tables });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/open-session`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await tableSessionsService.openTableSession(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.status(201).json(result);
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/replace-code`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    validateBody(tableReplaceCodeSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<ReplaceJoinCodeRequest>;
        const session = await tableSessionsService.replaceJoinCode(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? ""),
          {
            reason: String(body.reason ?? ""),
            disconnectAllGuests: Boolean(body.disconnectAllGuests),
          }
        );
        res.json({ session });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/transfer-control`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    validateBody(tableOptionalReasonSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as { reason?: string };
        const result = await tableSessionsService.transferController(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? ""),
          body.reason
        );
        res.json(result);
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/disconnect-guests`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    validateBody(tableOptionalReasonSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as { reason?: string };
        const session = await tableSessionsService.revokeController(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? ""),
          body.reason
        );
        res.json({ session });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/move`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    validateBody(tableMoveSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<MoveTableRequest>;
        const result = await tableSessionsService.moveTable(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? ""),
          String(body.destinationTableId ?? "")
        );
        res.json(result);
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/mark-clean`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const table = await tableSessionsService.markTableClean(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.json({ table });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/acknowledge-alert`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const session = await tableSessionsService.acknowledgeJoinAlert(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.json({ session });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.patch(
    `${API_PATHS.WAITER_TABLES}/:tableId/primary-diner`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    validateBody(tableChangePrimaryDinerSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<ChangePrimaryDinerRequest>;
        const session = await tableSessionsService.changePrimaryDiner(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? ""),
          {
            phone: String(body.phone ?? ""),
            reason: body.reason,
          }
        );
        res.json({ session });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.WAITER_TABLES}/:tableId/clear-allergy-hold`,
    auth,
    waiterOrAdmin,
    assignedOrAdmin,
    validateParams(tableIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const session = await tableSessionsService.clearAllergyHold(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.tableId ?? "")
        );
        res.json({ session });
      } catch (err) {
        handleTableError(err, res, next);
      }
    }
  );

  return router;
}
