import "dotenv/config";
import { loadApiConfig } from "./config/env.js";
import { createApp } from "./app.js";
import { createDbPool } from "./db/pool.js";
import { MenuService } from "./modules/menu/menu.service.js";
import { AiMetricsService } from "./modules/ai-ordering/ai-metrics.service.js";
import { OrdersService } from "./modules/orders/orders.service.js";
import { ServiceRequestsService } from "./modules/service-requests/service-requests.service.js";
import { WsTicketsService } from "./modules/ws-tickets/ws-tickets.service.js";
import { RealtimeHub } from "./realtime/realtime-hub.js";

const config = loadApiConfig();
const pool = config.supabaseDbUrl ? createDbPool(config) : undefined;

const realtimeHub = pool
  ? new RealtimeHub(new WsTicketsService(pool), {
      allowedOrigin: config.frontendOrigin,
    })
  : undefined;

const app = createApp(config, {
  pool,
  ...(realtimeHub ? realtimeHub.getAppHooks() : {}),
});

let sweepTimer: ReturnType<typeof setInterval> | undefined;
if (pool) {
  const hooks = realtimeHub?.getAppHooks();
  const serviceRequests = new ServiceRequestsService(pool, hooks?.serviceRequestEvents);
  const orders = new OrdersService(pool, new MenuService(pool), hooks?.orderEvents);
  const aiMetrics = new AiMetricsService(pool, config.aiRestaurantDailyCap, {
    inputPerMPaise: config.aiPriceInputPerMPaise,
    cachedPerMPaise: config.aiPriceCachedPerMPaise,
    outputPerMPaise: config.aiPriceOutputPerMPaise,
  });
  let lastAiCleanupAt = 0;
  const runSweeps = async () => {
    try {
      await serviceRequests.sweepDueEscalations();
      await orders.cleanupExpiredAllergies();
      if (Date.now() - lastAiCleanupAt >= 3_600_000) {
        lastAiCleanupAt = Date.now();
        await aiMetrics.cleanupExpiredMetrics();
      }
    } catch (err) {
      console.error("[sweep] failed:", err instanceof Error ? err.message : err);
    }
  };
  // Immediate startup sweep + 20s interval
  void runSweeps();
  sweepTimer = setInterval(() => {
    void runSweeps();
  }, 20_000);
}

const server = app.listen(config.port, () => {
  console.log(
    `[restaurant-api] listening on port ${config.port} (env=${config.environment}, data=${config.dataMode}, payment=${config.paymentMode}, db=${pool ? "configured" : "not_configured"})`
  );
});

if (realtimeHub) {
  realtimeHub.attach(server);
}

const shutdown = async () => {
  if (sweepTimer) clearInterval(sweepTimer);
  if (realtimeHub) {
    await realtimeHub.close().catch(() => {});
  }
  server.close(async () => {
    if (pool) {
      await pool.end().catch(() => {});
    }
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
