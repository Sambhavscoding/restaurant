import type { NextFunction, Request, Response } from "express";
import type { ApiErrorResponse } from "@restaurant/shared";
import { logSecurityEvent } from "../security/security-log.js";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Protects cookie-authenticated mutating endpoints against CSRF by validating
 * the Origin header against the configured frontend origin.
 */
export function createCsrfMiddleware(frontendOrigin: string) {
  const expectedOrigin = new URL(frontendOrigin).origin;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (!MUTATING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const origin = req.headers.origin;
    if (origin) {
      if (origin !== expectedOrigin) {
        logSecurityEvent({
          event: "csrf_rejected",
          requestId: (req as Request & { requestId?: string }).requestId,
          ip: req.ip || "unknown",
          route: `${req.method} ${req.path}`,
          outcome: "origin_mismatch",
        });
        const body: ApiErrorResponse = {
          error: {
            code: "CSRF_ORIGIN_MISMATCH",
            message: "Cross-origin state-changing request rejected.",
          },
        };
        res.status(403).json(body);
        return;
      }
      next();
      return;
    }

    // If a cookie is present without an Origin header (e.g. non-fetch form POST),
    // require an explicit X-Requested-With header that HTML forms cannot send.
    if (req.headers.cookie && req.headers["x-requested-with"] !== "fetch") {
      logSecurityEvent({
        event: "csrf_rejected",
        requestId: (req as Request & { requestId?: string }).requestId,
        ip: req.ip || "unknown",
        route: `${req.method} ${req.path}`,
        outcome: "missing_header",
      });
      const body: ApiErrorResponse = {
        error: {
          code: "CSRF_HEADER_REQUIRED",
          message: "Missing Origin or X-Requested-With header.",
        },
      };
      res.status(403).json(body);
      return;
    }

    next();
  };
}
