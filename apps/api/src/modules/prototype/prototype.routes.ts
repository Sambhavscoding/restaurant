import { Router } from "express";
import type { PrototypeStatusResponse } from "@restaurant/shared";
import type { ApiConfig } from "../../config/env.js";

const PLANNED_MODULES = [
  "identity-and-access",
  "restaurant-setup",
  "menu",
  "ordering",
  "payments-and-bills",
  "loyalty-and-pilot",
  "ai-ordering-adapter",
  "audit-and-privacy",
  "live-events",
];

/**
 * Exposes non-sensitive prototype status, active modes (dummy data / test-only payments),
 * and undecided post-pitch / owner-approval gates.
 */
export function createPrototypeRouter(config: ApiConfig): Router {
  const router = Router();

  router.get("/api/prototype/status", (_req, res) => {
    const payload: PrototypeStatusResponse = {
      appName: "Restaurant QR Ordering & Loyalty Prototype",
      version: "0.1.0",
      environment: config.environment,
      dataMode: config.dataMode,
      paymentMode: config.paymentMode,
      notices: [
        "Pitch prototype: dummy data only (including allergy examples).",
        "Test-only payment mode: no live charges or production credentials.",
        "Phone numbers and table codes are not phone-ownership verified in the prototype.",
      ],
      gates: {
        paymentGateway: "open_owner_approval",
        aiProvider: "open_post_pitch",
        liveHosting: "open_post_pitch",
      },
      modules: PLANNED_MODULES,
    };
    res.json(payload);
  });

  return router;
}
