import { Router, type Request, type Response, type NextFunction } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type RequestStaffOtpRequest,
  type VerifyStaffOtpRequest,
} from "@restaurant/shared";
import type { ApiConfig } from "../config/env.js";
import { validateBody } from "../middleware/validate.js";
import {
  staffRequestOtpSchema,
  staffVerifyOtpSchema,
} from "../security/validation-schemas.js";
import {
  parseCookies,
  requireStaffAuth,
  STAFF_SESSION_COOKIE_NAME,
} from "../middleware/staff-auth.middleware.js";
import { AuthServiceError, OTP_POLICY, StaffAuthService } from "./staff-auth.service.js";

function handleAuthError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof AuthServiceError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

function setStaffSessionCookie(res: Response, token: string, config: ApiConfig): void {
  const isHttps =
    config.environment === "prototype" || config.frontendOrigin.startsWith("https://");
  res.cookie(STAFF_SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    maxAge: OTP_POLICY.SESSION_EXPIRY_HOURS * 60 * 60 * 1000,
    // Host-only cookie: intentionally omit `domain` so it binds to the Vercel origin through the rewrite.
  });
}

function clearStaffSessionCookie(res: Response, config: ApiConfig): void {
  const isHttps =
    config.environment === "prototype" || config.frontendOrigin.startsWith("https://");
  res.clearCookie(STAFF_SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
  });
}

export function createStaffAuthRouter(
  config: ApiConfig,
  pool: Pick<Pool, "connect" | "query">,
  authService: StaffAuthService
): Router {
  const router = Router();

  router.post(
    API_PATHS.STAFF_AUTH_REQUEST_OTP,
    validateBody(staffRequestOtpSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<RequestStaffOtpRequest>;
        const result = await authService.requestOtp({
          email: String(body.email ?? ""),
          restaurantSlug: body.restaurantSlug,
          ip: req.ip ?? "unknown",
          userAgent: req.get("user-agent") ?? "unknown",
        });
        res.json(result);
      } catch (err) {
        handleAuthError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.STAFF_AUTH_VERIFY_OTP,
    validateBody(staffVerifyOtpSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<VerifyStaffOtpRequest>;
        const { sessionToken, session } = await authService.verifyOtp({
          email: String(body.email ?? ""),
          code: String(body.code ?? ""),
          restaurantSlug: body.restaurantSlug,
          ip: req.ip ?? "unknown",
          requestId: (req as Request & { requestId?: string }).requestId,
        });
        setStaffSessionCookie(res, sessionToken, config);
        res.json({ session });
      } catch (err) {
        handleAuthError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.STAFF_AUTH_LOGOUT,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies[STAFF_SESSION_COOKIE_NAME];
        if (token) {
          await authService.logoutSession(token);
        }
        clearStaffSessionCookie(res, config);
        res.json({ ok: true });
      } catch (err) {
        handleAuthError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.STAFF_AUTH_ME,
    requireStaffAuth(pool),
    (req: Request, res: Response) => {
      res.json({ session: req.staffSession });
    }
  );

  return router;
}
