import { Router } from "express";
import type { HealthResponse } from "@restaurant/shared";
import type { ApiConfig } from "../../config/env.js";

/**
 * Health check router.
 *
 * Per architecture §1 & §2:
 * - Supports the 10-minute Cloudflare Cron Trigger ping.
 * - MUST NOT query Supabase (keeps free-tier DB sleep behavior intact and avoids DB coupling).
 */
export function createHealthRouter(config: ApiConfig): Router {
  const router = Router();

  const handleHealth = (_req: unknown, res: { json: (body: HealthResponse) => void }) => {
    const payload: HealthResponse = {
      status: "ok",
      service: "restaurant-api",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      databaseQueried: false,
      prototype: {
        dataMode: config.dataMode,
        paymentMode: config.paymentMode,
        environment: config.environment,
      },
    };
    res.json(payload);
  };

  router.get("/health", handleHealth);
  router.get("/api/health", handleHealth);

  return router;
}
