import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type RecoveryOrderState,
} from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  orderIdParamsSchema,
  recoveryCheckOrderSchema,
  recoveryCheckTableSchema,
  recoveryStartSchema,
  tableIdParamsSchema,
} from "../../security/validation-schemas.js";
import { RecoveryService, RecoveryServiceError } from "./recovery.service.js";

function handleRecoveryError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof RecoveryServiceError) {
    res.status(err.statusCode).json({
      error: { code: err.code, message: err.message },
    } satisfies ApiErrorResponse);
    return;
  }
  next(err);
}

export function createRecoveryRouter(
  pool: Pick<Pool, "connect" | "query">,
  recoveryService: RecoveryService
): Router {
  const router = Router();
  const staffAuth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");
  const waiterOrAdmin = requireRole("waiter", "admin");

  router.get(
    API_PATHS.ADMIN_RECOVERY,
    staffAuth,
    waiterOrAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const status = await recoveryService.getStatus(req.staffSession!.restaurantId);
        res.json({ recovery: status });
      } catch (err) {
        handleRecoveryError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.ADMIN_RECOVERY_START,
    staffAuth,
    adminOnly,
    validateBody(recoveryStartSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as { notes?: string };
        const status = await recoveryService.startRecovery(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          body.notes
        );
        res.json({ recovery: status });
      } catch (err) {
        handleRecoveryError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_RECOVERY}/orders/:orderId/check`,
    staffAuth,
    waiterOrAdmin,
    validateParams(orderIdParamsSchema),
    validateBody(recoveryCheckOrderSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          recordedState?: RecoveryOrderState;
          freshAllergyChecked?: boolean;
        };
        const status = await recoveryService.checkOrder({
          restaurantId: req.staffSession!.restaurantId,
          staffId: req.staffSession!.staffId,
          orderId: String(req.params.orderId ?? ""),
          recordedState: body.recordedState as RecoveryOrderState,
          freshAllergyChecked: Boolean(body.freshAllergyChecked),
        });
        res.json({ recovery: status });
      } catch (err) {
        handleRecoveryError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_RECOVERY}/tables/:tableId/check`,
    staffAuth,
    waiterOrAdmin,
    validateParams(tableIdParamsSchema),
    validateBody(recoveryCheckTableSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as {
          paymentsReconciled?: boolean;
          codesReconciled?: boolean;
        };
        const status = await recoveryService.checkTable({
          restaurantId: req.staffSession!.restaurantId,
          staffId: req.staffSession!.staffId,
          tableId: String(req.params.tableId ?? ""),
          paymentsReconciled: Boolean(body.paymentsReconciled),
          codesReconciled: Boolean(body.codesReconciled),
        });
        res.json({ recovery: status });
      } catch (err) {
        handleRecoveryError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.ADMIN_RECOVERY_END,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const status = await recoveryService.endRecovery(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId
        );
        res.json({ recovery: status });
      } catch (err) {
        handleRecoveryError(err, res, next);
      }
    }
  );

  return router;
}
