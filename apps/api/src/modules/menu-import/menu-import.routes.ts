import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type MenuImportReviewDraftItem,
  type PublishMenuImportRequest,
} from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import { validateBody, validateParams } from "../../middleware/validate.js";
import {
  menuImportJobIdParamsSchema,
  menuImportPublishSchema,
  menuImportSaveDraftSchema,
} from "../../security/validation-schemas.js";
import { logSecurityEvent } from "../../security/security-log.js";
import { MenuServiceError } from "../menu/menu.service.js";
import {
  MENU_IMPORT_MAX_FILE_BYTES,
  MenuImportService,
  MenuImportServiceError,
} from "./menu-import.service.js";

function handleImportError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof MenuImportServiceError || err instanceof MenuServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  if (err instanceof multer.MulterError) {
    const code = err.code === "LIMIT_FILE_SIZE" ? "FILE_TOO_LARGE" : "UPLOAD_ERROR";
    const body: ApiErrorResponse = {
      error: { code, message: err.message },
    };
    res.status(400).json(body);
    return;
  }
  next(err);
}

export interface MenuImportRouterOptions {
  uploadLimiters?: RequestHandler[];
}

export function createMenuImportRouter(
  pool: Pick<Pool, "connect" | "query">,
  menuImportService: MenuImportService,
  options: MenuImportRouterOptions = {}
): Router {
  const router = Router();
  const auth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");
  const uploadLimiters = options.uploadLimiters ?? [];

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MENU_IMPORT_MAX_FILE_BYTES,
      files: 1,
    },
  });

  router.get(
    API_PATHS.ADMIN_MENU_IMPORTS,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const jobs = await menuImportService.listJobs(req.staffSession!.restaurantId);
        res.json({ jobs });
      } catch (err) {
        handleImportError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.ADMIN_MENU_IMPORTS,
    auth,
    adminOnly,
    ...uploadLimiters,
    (req: Request, res: Response, next: NextFunction) => {
      upload.single("file")(req, res, (err) => {
        if (err) {
          logSecurityEvent({
            event: "upload_rejected",
            requestId: (req as Request & { requestId?: string }).requestId,
            ip: req.ip || "unknown",
            actorType: "staff",
            actorId: req.staffSession?.staffId,
            restaurantId: req.staffSession?.restaurantId,
            route: `${req.method} ${req.path}`,
            outcome: err instanceof multer.MulterError ? err.code : "upload_error",
          });
          handleImportError(err, res, next);
          return;
        }
        next();
      });
    },
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const file = req.file;
        if (!file) {
          throw new MenuImportServiceError(
            "FILE_REQUIRED",
            "Please attach a menu file (PDF, JPG, or PNG).",
            400
          );
        }
        const job = await menuImportService.startImport(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          {
            buffer: file.buffer,
            originalname: file.originalname,
          }
        );
        res.status(202).json({ job });
      } catch (err) {
        handleImportError(err, res, next);
      }
    }
  );

  router.get(
    `${API_PATHS.ADMIN_MENU_IMPORTS}/:jobId`,
    auth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const job = await menuImportService.getJob(
          req.staffSession!.restaurantId,
          String(req.params.jobId ?? "")
        );
        res.json({ job });
      } catch (err) {
        handleImportError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_MENU_IMPORTS}/:jobId/retry`,
    auth,
    adminOnly,
    validateParams(menuImportJobIdParamsSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const job = await menuImportService.retryImportJob(
          req.staffSession!.restaurantId,
          String(req.params.jobId ?? "")
        );
        res.json({ job });
      } catch (err) {
        handleImportError(err, res, next);
      }
    }
  );

  router.put(
    `${API_PATHS.ADMIN_MENU_IMPORTS}/:jobId/draft`,
    auth,
    adminOnly,
    validateParams(menuImportJobIdParamsSchema),
    validateBody(menuImportSaveDraftSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as { items?: MenuImportReviewDraftItem[] };
        const job = await menuImportService.saveReviewDraft(
          req.staffSession!.restaurantId,
          String(req.params.jobId ?? ""),
          Array.isArray(body.items) ? body.items : []
        );
        res.json({ job });
      } catch (err) {
        handleImportError(err, res, next);
      }
    }
  );

  router.post(
    `${API_PATHS.ADMIN_MENU_IMPORTS}/:jobId/publish`,
    auth,
    adminOnly,
    validateParams(menuImportJobIdParamsSchema),
    validateBody(menuImportPublishSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<PublishMenuImportRequest>;
        const result = await menuImportService.publishImportJob(
          req.staffSession!.restaurantId,
          req.staffSession!.staffId,
          String(req.params.jobId ?? ""),
          {
            items: Array.isArray(body.items) ? body.items : [],
          }
        );
        res.json(result);
      } catch (err) {
        handleImportError(err, res, next);
      }
    }
  );

  return router;
}
