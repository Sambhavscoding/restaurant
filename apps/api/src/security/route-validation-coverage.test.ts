import test from "node:test";
import assert from "node:assert/strict";
import type { RequestHandler } from "express";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import {
  VALIDATION_SOURCE_SYMBOL,
  type ValidationSource,
} from "../middleware/validate.js";

/**
 * Explicit allowlist of mutating routes that intentionally do not use
 * validateBody / validateParams / validateQuery middleware.
 * Key format: "<METHOD> <PATH>" (e.g. "POST /api/payments/webhook").
 */
export const ROUTE_VALIDATION_ALLOWLIST: Record<string, string> = {
  // Raw body HMAC signature is verified before payload parsing inside PaymentsService.
  "POST /api/payments/webhook": "Webhook payload verified after raw-body HMAC signature check",
  // Validates with paymentOnlineSchema.safeParse inline AFTER checking paymentMode === "disabled" (403 precedence).
  "POST /api/payments/online": "Validated inline with paymentOnlineSchema after paymentMode guard",
  // Reads only the authenticated staff session cookie; no params, query, or body inputs.
  "POST /api/auth/staff/logout": "Cookie-only logout; no request inputs",
  // Multipart upload parsed by multer and inspected for magic bytes / zip safety / size inside MenuImportService.
  "POST /api/admin/menu/imports": "Multipart file upload validated by multer + inspectMenuUploadFile",
  // Uses only authenticated guest session (restaurantId, tableSessionId); no request inputs.
  "POST /api/bills/request": "No request inputs; derives table session from guest cookie",
};

interface RouteLayer {
  method?: string;
  handle: RequestHandler;
}

interface RouterLayer {
  name?: string;
  regexp?: RegExp;
  handle?: { stack?: RouterLayer[] };
  route?: {
    path: string | string[];
    methods: Record<string, boolean>;
    stack: RouteLayer[];
  };
}

interface CollectedRoute {
  method: string;
  path: string;
  handlers: RequestHandler[];
  validators: Set<ValidationSource>;
}

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

function extractValidators(handlers: RequestHandler[]): Set<ValidationSource> {
  const sources = new Set<ValidationSource>();
  for (const fn of handlers) {
    const tagged = (fn as RequestHandler & { [VALIDATION_SOURCE_SYMBOL]?: ValidationSource })[
      VALIDATION_SOURCE_SYMBOL
    ];
    if (tagged) sources.add(tagged);
  }
  return sources;
}

function collectMutatingRoutes(app: ReturnType<typeof createApp>): CollectedRoute[] {
  const router = (app as unknown as { _router?: { stack?: RouterLayer[] } })._router;
  if (!router?.stack) {
    throw new Error("Could not inspect Express router stack.");
  }

  // Merge handlers across duplicate route registrations (e.g. app.post rate limiters + router.post handler).
  const byKey = new Map<string, CollectedRoute>();

  function walk(stack: RouterLayer[], prefix: string): void {
    for (const layer of stack) {
      if (layer.route) {
        const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const method of Object.keys(layer.route.methods)) {
          const upper = method.toUpperCase();
          if (!MUTATING_METHODS.has(upper)) continue;
          const handlers = layer.route.stack.map((s) => s.handle);
          const validators = extractValidators(handlers);
          for (const p of paths) {
            const fullPath = `${prefix}${p}`.replace(/\/+/g, "/") || "/";
            const key = `${upper} ${fullPath}`;
            const existing = byKey.get(key);
            if (existing) {
              existing.handlers.push(...handlers);
              for (const v of validators) existing.validators.add(v);
            } else {
              byKey.set(key, { method: upper, path: fullPath, handlers, validators });
            }
          }
        }
      } else if (layer.name === "router" && layer.handle?.stack) {
        // All routers in this app are mounted at root (""), so prefix stays unchanged.
        walk(layer.handle.stack, prefix);
      }
    }
  }

  walk(router.stack, "");
  return Array.from(byKey.values()).sort((a, b) =>
    `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`)
  );
}

function detectRequiredSources(route: CollectedRoute): ValidationSource[] {
  const needed = new Set<ValidationSource>();
  if (/\/:[^/]+/.test(route.path)) {
    needed.add("params");
  }
  for (const fn of route.handlers) {
    const tagged = (fn as RequestHandler & { [VALIDATION_SOURCE_SYMBOL]?: ValidationSource })[
      VALIDATION_SOURCE_SYMBOL
    ];
    if (tagged) continue;
    const src = fn.toString();
    if (/\breq\.params\b/.test(src)) needed.add("params");
    if (/\breq\.query\b/.test(src)) needed.add("query");
    if (/\breq\.body\b/.test(src)) needed.add("body");
  }
  return Array.from(needed).sort();
}

test("SEC-14 coverage: every mutating route validates all inputs it reads", () => {
  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const mockPool = {
    connect: async () => ({
      query: async () => ({ rows: [] }),
      release: () => {},
    }),
    query: async () => ({ rows: [] }),
  };

  const app = createApp(config, { pool: mockPool as never });
  const routes = collectMutatingRoutes(app);
  assert.ok(routes.length > 0, "Expected to enumerate at least one mutating route.");

  const missing: string[] = [];
  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    if (Object.prototype.hasOwnProperty.call(ROUTE_VALIDATION_ALLOWLIST, key)) {
      continue;
    }
    const required = detectRequiredSources(route);
    const unvalidated = required.filter((source) => !route.validators.has(source));
    if (unvalidated.length > 0) {
      missing.push(`${key} — missing: ${unvalidated.join(", ")}`);
    }
  }

  assert.equal(
    missing.length,
    0,
    `Unvalidated mutating routes (${missing.length}):\n${missing.map((m) => `  - ${m}`).join("\n")}`
  );
});
