import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { API_PATHS } from "@restaurant/shared";
import { requireRole, requireStaffAuth } from "../../middleware/staff-auth.middleware.js";
import type { AiMetricsService } from "./ai-metrics.service.js";

export function createAiMetricsRouter(
  pool: Pick<Pool, "connect" | "query">,
  metricsService: AiMetricsService
): Router {
  const router = Router();
  const staffAuth = requireStaffAuth(pool);
  const adminOnly = requireRole("admin");

  router.get(
    API_PATHS.ADMIN_AI_METRICS,
    staffAuth,
    adminOnly,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const metrics = await metricsService.getAdminMetrics(req.staffSession!.restaurantId);
        res.json(metrics);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
