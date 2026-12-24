import { Router, type Request, type Response, type NextFunction } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type CreateStaffMemberRequest,
} from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../middleware/validate.js";
import {
  staffCreateSchema,
  staffIdParamsSchema,
} from "../security/validation-schemas.js";
import { AuthServiceError, StaffAuthService } from "./staff-auth.service.js";

function handleStaffError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof AuthServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createStaffManagementRouter(
  pool: Pick<Pool, "connect" | "query">,
  authService: StaffAuthService
): Router {
  const router = Router();
  const auth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");

  router.get(
    API_PATHS.STAFF_MEMBERS,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const staff = await authService.listStaff(req.staffSession!.restaurantId);
        res.json({ staff });
      } catch (err) {
        handleStaffError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.STAFF_MEMBERS,
    auth,
    adminOnly,
    validateBody(staffCreateSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CreateStaffMemberRequest>;
        const created = await authService.createStaff(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          {
            email: String(body.email ?? ""),
            displayName: String(body.displayName ?? ""),
            role: body.role as CreateStaffMemberRequest["role"],
          }
        );
        res.status(201).json({ member: created });
      } catch (err) {
        handleStaffError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.STAFF_MEMBERS}/:staffId/deactivate`,
    auth,
    adminOnly,
    validateParams(staffIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        await authService.deactivateStaff(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.staffId ?? "")
        );
        res.json({ ok: true });
      } catch (err) {
        handleStaffError(err, res, next);
      }
    }
  );

  return router;
}
