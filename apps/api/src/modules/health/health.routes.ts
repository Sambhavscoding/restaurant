import { Router, type Request, type Response } from "express";
import type { Pool } from "pg";
import type { HealthResponse } from "@restaurant/shared";
import type { ApiConfig } from "../../config/env.js";

const HEALTH_DB_TIMEOUT_MS = 5_000;

/**
 * Health check router.
 *
 * When a database pool is configured, runs a lightweight `SELECT 1` with a
 * short timeout so orchestrators and uptime monitors detect DB outages.
 * When no pool is attached (e.g. standalone app unit tests), returns ok with
 * `databaseQueried: false`.
 */
export function createHealthRouter(
  config: ApiConfig,
  pool?: Pick<Pool, "query">
): Router {
  const router = Router();

  const handleHealth = async (_req: Request, res: Response) => {
    let databaseQueried = false;
    let database: HealthResponse["database"] = "not_configured";
    let dbOk = true;

    if (pool) {
      databaseQueried = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          pool.query("SELECT 1"),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Health DB check timed out")),
              HEALTH_DB_TIMEOUT_MS
            );
          }),
        ]);
        database = "ok";
      } catch {
        database = "error";
        dbOk = false;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    const payload: HealthResponse = {
      status: dbOk ? "ok" : "error",
      service: "restaurant-api",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      databaseQueried,
      database,
      prototype: {
        dataMode: config.dataMode,
        paymentMode: config.paymentMode,
        environment: config.environment,
      },
    };
    res.status(dbOk ? 200 : 503).json(payload);
  };

  router.get("/health", handleHealth);
  router.get("/api/health", handleHealth);

  return router;
}
