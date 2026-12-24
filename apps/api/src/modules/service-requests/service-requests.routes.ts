import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type CreateServiceRequestInput,
} from "@restaurant/shared";
import { requireGuestAuth } from "../../middleware/guest-auth.middleware.js";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  serviceRequestCreateSchema,
  serviceRequestIdParamsSchema,
} from "../../security/validation-schemas.js";
import {
  ServiceRequestError,
  ServiceRequestsService,
} from "./service-requests.service.js";

function handleServiceRequestError(
  err: unknown,
  res: Response,
  next: NextFunction
): void {
  if (err instanceof ServiceRequestError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

export function createServiceRequestsRouter(
  pool: Pick<Pool, "connect" | "query">,
  service: ServiceRequestsService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);
  const staffAuth = requireStaffAuth(pool);
  const waiterOrAdmin = requireRole("waiter", "admin");

  router.get(
    API_PATHS.SERVICE_REQUESTS_GUEST,
    guestAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const requests = await service.listGuestRequests(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId
        );
        res.json({ requests });
      } catch (err) {
        handleServiceRequestError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.SERVICE_REQUESTS_GUEST,
    guestAuth,
    validateBody(serviceRequestCreateSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<CreateServiceRequestInput>;
        const request = await service.createRequest(
          req.guestSession!.restaurantId,
          req.guestSession!.tableSessionId,
          body.requestType as CreateServiceRequestInput["requestType"]
        );
        res.status(201).json({ request });
      } catch (err) {
        handleServiceRequestError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.SERVICE_REQUESTS_STAFF,
    staffAuth,
    waiterOrAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const requests = await service.listStaffRequests(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role
        );
        res.json({ requests });
      } catch (err) {
        handleServiceRequestError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.SERVICE_REQUESTS_STAFF}/:requestId/acknowledge`,
    staffAuth,
    waiterOrAdmin,
    validateParams(serviceRequestIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const request = await service.acknowledgeRequest(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role,
          String(req.params.requestId ?? "")
        );
        res.json({ request });
      } catch (err) {
        handleServiceRequestError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.SERVICE_REQUESTS_STAFF}/:requestId/resolve`,
    staffAuth,
    waiterOrAdmin,
    validateParams(serviceRequestIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const request = await service.resolveRequest(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          req.staffSession!.role,
          String(req.params.requestId ?? "")
        );
        res.json({ request });
      } catch (err) {
        handleServiceRequestError(err, res, next);
      }
    }
  );

  return router;
}
