import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import {
  API_PATHS,
  type ApiErrorResponse,
  type GuestJoinRequest,
} from "@restaurant/shared";
import type { ApiConfig } from "../../config/env.js";
import { validateBody, validateQuery } from "../../middleware/validate.js";
import {
  guestJoinInfoQuerySchema,
  guestJoinSchema,
} from "../../security/validation-schemas.js";
import { parseCookies } from "../../middleware/staff-auth.middleware.js";
import {
  GUEST_DEVICE_COOKIE_NAME,
  GUEST_SESSION_COOKIE_NAME,
  requireGuestAuth,
} from "../../middleware/guest-auth.middleware.js";
import { generateOpaqueToken } from "./guest-crypto.js";
import { GuestJoinError, GuestJoinService } from "./guest-join.service.js";

function handleGuestError(err: unknown, res: Response, next: NextFunction): void {
  if (err instanceof GuestJoinError) {
    const body: ApiErrorResponse = {
      error: { code: err.code, message: err.message },
    };
    res.status(err.statusCode).json(body);
    return;
  }
  next(err);
}

function setHostOnlyCookie(
  res: Response,
  config: ApiConfig,
  name: string,
  value: string,
  maxAgeMs: number
): void {
  const isHttps = config.frontendOrigin.startsWith("https://");
  res.cookie(name, value, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeMs,
  });
}

export function createGuestJoinRouter(
  config: ApiConfig,
  pool: Pick<Pool, "connect" | "query">,
  guestJoinService: GuestJoinService
): Router {
  const router = Router();
  const guestAuth = requireGuestAuth(pool);

  router.get(
    API_PATHS.GUEST_JOIN_INFO,
    validateQuery(guestJoinInfoQuerySchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const qrToken = typeof req.query.table === "string" ? req.query.table : "";
        const info = await guestJoinService.getJoinInfo(qrToken);

        const cookies = parseCookies(req.headers.cookie);
        if (!cookies[GUEST_DEVICE_COOKIE_NAME]) {
          guestJoinService.checkDeviceMintRateLimit(req.ip ?? "unknown");
          setHostOnlyCookie(
            res,
            config,
            GUEST_DEVICE_COOKIE_NAME,
            generateOpaqueToken(),
            7 * 24 * 60 * 60 * 1000
          );
        }

        res.json(info);
      } catch (err) {
        handleGuestError(err, res, next);
      }
    }
  );

  router.post(
    API_PATHS.GUEST_JOIN,
    validateBody(guestJoinSchema),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = parseCookies(req.headers.cookie);
        let deviceId = cookies[GUEST_DEVICE_COOKIE_NAME];
        if (!deviceId) {
          guestJoinService.checkDeviceMintRateLimit(req.ip ?? "unknown");
          deviceId = generateOpaqueToken();
          setHostOnlyCookie(
            res,
            config,
            GUEST_DEVICE_COOKIE_NAME,
            deviceId,
            7 * 24 * 60 * 60 * 1000
          );
        }

        const body = (req.body ?? {}) as Partial<GuestJoinRequest>;
        const result = await guestJoinService.joinTable({
          qrToken: String(body.qrToken ?? ""),
          code: String(body.code ?? ""),
          phone: String(body.phone ?? ""),
          deviceId,
          ip: req.ip ?? "unknown",
        });

        setHostOnlyCookie(
          res,
          config,
          GUEST_SESSION_COOKIE_NAME,
          result.guestToken,
          12 * 60 * 60 * 1000
        );

        res.status(201).json({
          guestSession: result.guestSession,
          primaryDinerChanged: result.primaryDinerChanged,
        });
      } catch (err) {
        handleGuestError(err, res, next);
      }
    }
  );

  router.get(
    API_PATHS.GUEST_ME,
    guestAuth,
    (req: Request, res: Response) => {
      res.json({ guestSession: req.guestSession });
    }
  );

  return router;
}
